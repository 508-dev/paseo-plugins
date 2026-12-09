import {
  launch,
  KnownDevices,
  type Browser,
  type BrowserContext,
  type Page,
  type KeyInput,
  type TouchHandle,
} from "puppeteer-core";
import { normalizeUrl, DEVICES, type BrowserAction, type DevicePreset } from "../shared/browser";

interface Session {
  context: BrowserContext;
  page: Page | null;
  pages: Set<Page>;
  device: DevicePreset;
}

const mobileDevices = {
  iphone: KnownDevices["iPhone 13"],
  pixel: KnownDevices["Pixel 5"],
  ipad: KnownDevices["iPad Mini"],
} as const;
const { width: desktopWidth, height: desktopHeight } = DEVICES.desktop;
const desktopViewport = { width: desktopWidth, height: desktopHeight };

/** Each workspace gets its own cookies and page; Chromium is shared by the plugin process. */
export class RemoteBrowser {
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;
  private readonly sessions = new Map<string, Session>();
  private readonly opening = new Map<string, Promise<Session>>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly devices = new WeakMap<Page, DevicePreset>();
  private readonly emulating = new WeakMap<Page, Promise<void>>();
  private readonly touches = new WeakMap<Page, TouchHandle>();
  private stopped = false;

  constructor(private readonly startBrowser: typeof launch = launch) {}

  async control(
    input: BrowserAction,
    capture = true,
  ): Promise<{ url: string; title: string; image: string; device: DevicePreset }> {
    if (this.stopped) throw new Error("Remote browser is stopping");
    const previous = this.queues.get(input.workspaceId) ?? Promise.resolve();
    const pending = previous.catch(() => {}).then(() => this.perform(input, capture));
    this.queues.set(input.workspaceId, pending);
    try {
      return await pending;
    } finally {
      if (this.queues.get(input.workspaceId) === pending) this.queues.delete(input.workspaceId);
    }
  }

  private async perform(input: BrowserAction, capture: boolean) {
    const session = await this.session(input.workspaceId);
    const page = await this.activePage(session);
    const { width, height } = DEVICES[session.device];
    switch (input.action) {
      case "device": {
        const previous = session.device;
        session.device = input.device;
        try {
          await this.applyDevice(session, page);
        } catch (error) {
          session.device = previous;
          throw error;
        }
        break;
      }
      case "navigate":
        await page.goto(normalizeUrl(input.url), {
          waitUntil: "domcontentloaded",
          timeout: 20_000,
        });
        break;
      case "click": {
        if (input.device && input.device !== session.device) break;
        const x = clamp(input.x, width);
        const y = clamp(input.y, height);
        if (session.device === "desktop") await page.mouse.click(x, y);
        else await page.touchscreen.tap(x, y);
        break;
      }
      case "pointer": {
        if (input.device && input.device !== session.device) break;
        const x = clamp(input.x, width);
        const y = clamp(input.y, height);
        if (session.device !== "desktop" && input.button === "left") {
          const touch = this.touches.get(page);
          if (input.phase === "down" && !touch)
            this.touches.set(page, await page.touchscreen.touchStart(x, y));
          if (input.phase === "move") await touch?.move(x, y);
          if (input.phase === "up") await this.endTouch(page);
        } else {
          await page.mouse.move(x, y);
          if (input.phase === "down") await page.mouse.down({ button: input.button });
          if (input.phase === "up") await page.mouse.up({ button: input.button });
        }
        break;
      }
      case "type":
        await page.keyboard.sendCharacter(input.text);
        break;
      case "key":
        if (input.phase === "down") await page.keyboard.down(input.key as KeyInput);
        else if (input.phase === "up") await page.keyboard.up(input.key as KeyInput);
        else await page.keyboard.press(input.key as KeyInput);
        break;
      case "scroll":
        await page.mouse.wheel({ deltaX: input.x, deltaY: input.y });
        break;
      case "back":
        await page.goBack({ waitUntil: "domcontentloaded", timeout: 20_000 });
        break;
      case "forward":
        await page.goForward({ waitUntil: "domcontentloaded", timeout: 20_000 });
        break;
      case "reload":
        await page.reload({ waitUntil: "domcontentloaded", timeout: 20_000 });
        break;
      case "snapshot":
        break;
    }
    if (!capture)
      return { url: page.url(), title: await page.title(), image: "", device: session.device };
    // Diagnostic snapshots wait for immediate DOM updates; interactive clients use the stream.
    await new Promise((resolve) => setTimeout(resolve, 80));
    const capturePage = await this.activePage(session);
    const image = await capturePage.screenshot({ type: "jpeg", quality: 68, encoding: "base64" });
    return {
      url: capturePage.url(),
      title: await capturePage.title(),
      image,
      device: session.device,
    };
  }

  async page(workspaceId: string): Promise<Page> {
    if (this.stopped) throw new Error("Remote browser is stopping");
    return this.activePage(await this.session(workspaceId));
  }

  private launchBrowser(): Promise<Browser> {
    if (this.browser?.connected) return Promise.resolve(this.browser);
    this.launching ??= this.startBrowser({
      headless: true,
      pipe: true,
      protocolTimeout: 20_000,
      defaultViewport: desktopViewport,
      ...(process.env.PASEO_BROWSER_EXECUTABLE
        ? { executablePath: process.env.PASEO_BROWSER_EXECUTABLE }
        : { channel: "chrome" }),
    })
      .then((browser) => {
        this.browser = browser;
        browser.once("disconnected", () => {
          if (this.browser !== browser) return;
          this.browser = null;
          this.sessions.clear();
        });
        return browser;
      })
      .finally(() => {
        this.launching = null;
      });
    return this.launching;
  }

  private async session(workspaceId: string): Promise<Session> {
    const existing = this.sessions.get(workspaceId);
    if (existing) return existing;
    const existingOpening = this.opening.get(workspaceId);
    if (existingOpening) return existingOpening;
    const pending = this.createSession(workspaceId);
    this.opening.set(workspaceId, pending);
    try {
      return await pending;
    } finally {
      if (this.opening.get(workspaceId) === pending) this.opening.delete(workspaceId);
    }
  }

  private async createSession(workspaceId: string): Promise<Session> {
    const browser = await this.launchBrowser();
    const context = await browser.createBrowserContext();
    const session: Session = { context, page: null, pages: new Set(), device: "desktop" };
    try {
      await this.activePage(session);
      this.sessions.set(workspaceId, session);
      return session;
    } catch (error) {
      await context.close().catch(() => {});
      throw error;
    }
  }

  private async activePage(session: Session): Promise<Page> {
    const page =
      session.page && !session.page.isClosed() ? session.page : await session.context.newPage();
    if (!session.pages.has(page)) await this.trackPage(session, page);
    await this.applyDevice(session, page);
    return page;
  }

  private async trackPage(session: Session, page: Page): Promise<void> {
    await configurePage(page);
    this.devices.set(page, "desktop");
    await this.applyDevice(session, page);
    if (page.isClosed()) return;
    session.pages.add(page);
    session.page = page;
    page.once("close", () => {
      session.pages.delete(page);
      if (session.page === page)
        session.page = [...session.pages].filter((item) => !item.isClosed()).at(-1) ?? null;
    });
    page.on("popup", (popup) => {
      if (popup)
        void this.trackPage(session, popup).catch(() => {
          void popup.close().catch(() => {});
        });
    });
  }

  device(page: Page): DevicePreset | undefined {
    return this.emulating.has(page) ? undefined : this.devices.get(page);
  }

  private async applyDevice(session: Session, page: Page): Promise<void> {
    // A stream and an action can both reach this page during the same emulation change.
    while (this.devices.get(page) !== session.device || this.emulating.has(page)) {
      const existing = this.emulating.get(page);
      if (existing) {
        await existing;
        continue;
      }
      const next = session.device;
      const pending = this.emulate(page, next);
      this.emulating.set(page, pending);
      try {
        await pending;
        this.devices.set(page, next);
      } catch (error) {
        this.devices.delete(page);
        throw error;
      } finally {
        this.emulating.delete(page);
      }
    }
  }

  private async emulate(page: Page, device: DevicePreset) {
    await this.endTouch(page);
    await page.mouse.reset();
    const previous = page.viewport();
    const mobile = device === "desktop" ? undefined : mobileDevices[device];
    const { width, height } = DEVICES[device];
    await page.setUserAgent({ userAgent: mobile?.userAgent ?? "" });
    await page.setViewport({ ...mobile?.viewport, width, height });
    // Puppeteer reloads when switching touch or mobile mode. Refresh between mobile
    // presets too so the server sees the new user agent.
    if (previous?.isMobile && mobile && page.url() !== "about:blank")
      await page.reload({ waitUntil: "domcontentloaded" });
  }

  private async endTouch(page: Page) {
    const touch = this.touches.get(page);
    this.touches.delete(page);
    await touch?.end();
  }

  async closeWorkspace(workspaceId: string): Promise<void> {
    await this.queues.get(workspaceId)?.catch(() => {});
    await this.opening.get(workspaceId)?.catch(() => {});
    const session = this.sessions.get(workspaceId);
    this.sessions.delete(workspaceId);
    await session?.context.close();
  }

  async close(): Promise<void> {
    this.stopped = true;
    await Promise.allSettled(this.queues.values());
    await Promise.allSettled(this.opening.values());
    await Promise.allSettled([...this.sessions.values()].map((session) => session.context.close()));
    this.sessions.clear();
    await this.browser?.close();
    this.browser = null;
  }
}

async function configurePage(page: Page): Promise<void> {
  page.setDefaultTimeout(20_000);
  page.on("dialog", (dialog) => {
    void dialog.dismiss().catch(() => {});
  });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const protocol = new URL(request.url()).protocol;
    const pending = ["http:", "https:", "data:", "blob:"].includes(protocol)
      ? request.continue()
      : request.abort();
    // Requests may disappear while their page or browser is closing.
    void pending.catch(() => {});
  });
}

function clamp(value: number, limit: number): number {
  if (!Number.isFinite(value)) throw new Error("Pointer coordinate must be finite");
  return Math.max(0, Math.min(limit - 1, value));
}
