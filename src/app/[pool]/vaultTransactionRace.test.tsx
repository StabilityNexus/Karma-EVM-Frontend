import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

interface ListenerEntry {
  fn: (event: DomEvent) => void;
  capture: boolean;
}

interface DomEvent {
  type: string;
  bubbles: boolean;
  cancelable: boolean;
  target?: FakeNode;
  currentTarget?: FakeNode;
  stopPropagation: () => void;
  preventDefault: () => void;
}

const domGlobals = vi.hoisted(() => {
  class FakeNode {
    nodeType: number;
    nodeName: string;
    ownerDocument: FakeDocument | null;
    childNodes: FakeNode[] = [];
    parentNode: FakeNode | null = null;
    style: Record<string, string> = {};
    nodeValue: string | null = null;
    data = "";
    disabled = false;
    private listeners = new Map<string, ListenerEntry[]>();
    private attrs = new Map<string, string>();

    constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument | null) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.ownerDocument = ownerDocument;
    }

    get firstChild(): FakeNode | null {
      return this.childNodes[0] ?? null;
    }

    get lastChild(): FakeNode | null {
      return this.childNodes[this.childNodes.length - 1] ?? null;
    }

    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
    }

    get previousSibling(): FakeNode | null {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx > 0 ? this.parentNode.childNodes[idx - 1] : null;
    }

    get textContent(): string {
      if (this.nodeType === 3) return this.nodeValue ?? "";
      return this.childNodes.map((child) => child.textContent).join("");
    }

    set textContent(value: string) {
      if (this.nodeType === 3) {
        this.nodeValue = String(value);
        this.data = this.nodeValue;
        return;
      }
      for (const child of this.childNodes) {
        child.parentNode = null;
      }
      this.childNodes = [];
      if (value !== "" && value != null && this.ownerDocument) {
        this.appendChild(this.ownerDocument.createTextNode(String(value)));
      }
    }

    appendChild(child: FakeNode): FakeNode {
      return this.insertBefore(child, null);
    }

    insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode {
      if (child.parentNode) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      const idx = ref ? this.childNodes.indexOf(ref) : -1;
      if (idx === -1) {
        this.childNodes.push(child);
      } else {
        this.childNodes.splice(idx, 0, child);
      }
      return child;
    }

    removeChild(child: FakeNode): FakeNode {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    setAttribute(name: string, value: string): void {
      this.attrs.set(name, String(value));
      if (name === "disabled") this.disabled = true;
    }

    removeAttribute(name: string): void {
      this.attrs.delete(name);
      if (name === "disabled") this.disabled = false;
    }

    hasAttribute(name: string): boolean {
      return this.attrs.has(name);
    }

    getAttribute(name: string): string | null {
      return this.attrs.get(name) ?? null;
    }

    addEventListener(type: string, fn: (event: DomEvent) => void, opts?: boolean | { capture?: boolean }): void {
      const capture = Boolean(typeof opts === "boolean" ? opts : opts?.capture);
      const list = this.listeners.get(type) ?? [];
      list.push({ fn, capture });
      this.listeners.set(type, list);
    }

    removeEventListener(type: string, fn: (event: DomEvent) => void, opts?: boolean | { capture?: boolean }): void {
      const capture = Boolean(typeof opts === "boolean" ? opts : opts?.capture);
      const list = this.listeners.get(type) ?? [];
      this.listeners.set(
        type,
        list.filter((entry) => !(entry.fn === fn && entry.capture === capture))
      );
    }

    dispatchEvent(event: DomEvent): boolean {
      event.target = event.target ?? this;
      const path: FakeNode[] = [this];
      for (let current = this.parentNode; current; current = current.parentNode) {
        path.push(current);
      }
      for (let i = path.length - 1; i >= 0; i--) {
        event.currentTarget = path[i];
        for (const entry of path[i].listeners.get(event.type) ?? []) {
          if (entry.capture) entry.fn.call(path[i], event);
        }
      }
      for (let i = 0; i < path.length; i++) {
        event.currentTarget = path[i];
        for (const entry of path[i].listeners.get(event.type) ?? []) {
          if (!entry.capture) entry.fn.call(path[i], event);
        }
      }
      return true;
    }

    contains(other: FakeNode | null): boolean {
      for (let current = other; current; current = current.parentNode) {
        if (current === this) return true;
      }
      return false;
    }

    focus(): void {}
  }

  class FakeElement extends FakeNode {
    tagName: string;
    localName: string;
    namespaceURI = "http://www.w3.org/1999/xhtml";
    placeholder = "";
    className = "";

    constructor(tag: string, ownerDocument: FakeDocument) {
      super(1, tag.toUpperCase(), ownerDocument);
      this.tagName = this.nodeName;
      this.localName = tag.toLowerCase();
    }
  }

  class FakeHTMLInputElement extends FakeElement {
    private internalValue = "";
    type = "text";

    get value(): string {
      return this.internalValue;
    }

    set value(next: string) {
      this.internalValue = String(next);
    }
  }

  class FakeIFrameElement extends FakeElement {}

  class FakeDocument extends FakeNode {
    defaultView: Record<string, unknown> | null = null;
    body: FakeElement | null = null;
    documentElement: FakeElement | null = null;
    oninput = null;
    onchange = null;

    constructor() {
      super(9, "#document", null);
      this.ownerDocument = this;
    }

    createElement(tag: string): FakeElement {
      if (tag.toLowerCase() === "input") return new FakeHTMLInputElement(tag, this);
      return new FakeElement(tag, this);
    }

    createElementNS(ns: string, tag: string): FakeElement {
      const element = this.createElement(tag);
      element.namespaceURI = ns;
      return element;
    }

    createTextNode(text: string): FakeNode {
      const node = new FakeNode(3, "#text", this);
      node.nodeValue = String(text);
      node.data = node.nodeValue;
      return node;
    }

    createComment(text: string): FakeNode {
      const node = new FakeNode(8, "#comment", this);
      node.nodeValue = String(text);
      node.data = node.nodeValue;
      return node;
    }
  }

  const doc = new FakeDocument();
  doc.documentElement = doc.createElement("html");
  doc.body = doc.createElement("body");
  doc.documentElement.appendChild(doc.body);

  const nav = { userAgent: "node" };
  const win = {
    document: doc,
    navigator: nav,
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: () => ({}),
    setTimeout,
    clearTimeout,
    queueMicrotask,
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLInputElement: FakeHTMLInputElement,
    HTMLButtonElement: FakeElement,
    HTMLIFrameElement: FakeIFrameElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  doc.defaultView = win;

  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    Node: globalThis.Node,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    HTMLInputElement: globalThis.HTMLInputElement,
    HTMLButtonElement: globalThis.HTMLButtonElement,
    HTMLIFrameElement: globalThis.HTMLIFrameElement,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
  };

  Object.assign(globalThis, {
    window: win,
    document: doc,
    navigator: nav,
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLInputElement: FakeHTMLInputElement,
    HTMLButtonElement: FakeElement,
    HTMLIFrameElement: FakeIFrameElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });

  return { doc, win, FakeElement, FakeHTMLInputElement, previous };
});

type WriteHookState = {
  data: `0x${string}` | undefined;
  isPending: boolean;
  writeContractAsync: ReturnType<typeof vi.fn>;
  reset: ReturnType<typeof vi.fn>;
};

type ReceiptHookState = {
  isLoading: boolean;
  isSuccess: boolean;
  isError: boolean;
  error: Error | null;
};

const mocks = vi.hoisted(() => {
  let toastSeq = 0;
  let writeHookCallIndex = 0;
  let readContractsCallIndex = 0;

  const approveWrite: WriteHookState = {
    data: undefined,
    isPending: false,
    writeContractAsync: vi.fn(),
    reset: vi.fn(),
  };
  const tradeWrite: WriteHookState = {
    data: undefined,
    isPending: false,
    writeContractAsync: vi.fn(),
    reset: vi.fn(),
  };
  const approveReceipt: ReceiptHookState = {
    isLoading: false,
    isSuccess: false,
    isError: false,
    error: null,
  };
  const tradeReceipt: ReceiptHookState = {
    isLoading: false,
    isSuccess: false,
    isError: false,
    error: null,
  };

  const state = {
    address: "0x1111111111111111111111111111111111111111" as `0x${string}`,
    chainId: 11155111,
    balance: BigInt("1000000000"), // 1,000 USDC (6 decimals)
    allowance: BigInt(0),
    approveHash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as `0x${string}`,
    tradeHash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as `0x${string}`,
  };

  const toast = {
    loading: vi.fn((_msg: string, opts?: { id?: string | number }) => opts?.id ?? `toast-${++toastSeq}`),
    success: vi.fn((_msg: string, opts?: { id?: string | number }) => opts?.id ?? `toast-${++toastSeq}`),
    info: vi.fn((_msg: string, opts?: { id?: string | number }) => opts?.id ?? `toast-${++toastSeq}`),
    error: vi.fn((_msg: string, opts?: { id?: string | number }) => opts?.id ?? `toast-${++toastSeq}`),
    warning: vi.fn((_msg: string, opts?: { id?: string | number }) => opts?.id ?? `toast-${++toastSeq}`),
  };

  let testSeq = 0;

  const resetAll = () => {
    toastSeq = 0;
    writeHookCallIndex = 0;
    readContractsCallIndex = 0;
    testSeq += 1;
    state.address = `0x${testSeq.toString(16).padStart(40, "0")}` as `0x${string}`;
    state.balance = BigInt("1000000000");
    state.allowance = BigInt(0);

    approveWrite.data = undefined;
    approveWrite.isPending = false;
    approveWrite.writeContractAsync = vi.fn();
    approveWrite.reset = vi.fn(() => {
      approveWrite.data = undefined;
      approveWrite.isPending = false;
    });

    tradeWrite.data = undefined;
    tradeWrite.isPending = false;
    tradeWrite.writeContractAsync = vi.fn();
    tradeWrite.reset = vi.fn(() => {
      tradeWrite.data = undefined;
      tradeWrite.isPending = false;
    });

    approveReceipt.isLoading = false;
    approveReceipt.isSuccess = false;
    approveReceipt.isError = false;
    approveReceipt.error = null;

    tradeReceipt.isLoading = false;
    tradeReceipt.isSuccess = false;
    tradeReceipt.isError = false;
    tradeReceipt.error = null;

    toast.loading.mockClear();
    toast.success.mockClear();
    toast.info.mockClear();
    toast.error.mockClear();
    toast.warning.mockClear();
  };

  const beginRender = () => {
    writeHookCallIndex = 0;
    readContractsCallIndex = 0;
  };

  const nextWriteHook = () => {
    const idx = writeHookCallIndex % 2;
    writeHookCallIndex += 1;
    return idx === 0 ? approveWrite : tradeWrite;
  };

  const nextReadContracts = () => {
    const idx = readContractsCallIndex % 2;
    readContractsCallIndex += 1;
    if (idx === 0) {
      return { data: [{ result: state.balance }] };
    }
    return { data: [{ result: state.allowance }] };
  };

  return {
    approveWrite,
    tradeWrite,
    approveReceipt,
    tradeReceipt,
    state,
    toast,
    resetAll,
    beginRender,
    nextWriteHook,
    nextReadContracts,
  };
});

vi.mock("wagmi", () => ({
  useAccount: () => ({
    address: mocks.state.address,
    chainId: mocks.state.chainId,
    isConnected: true,
  }),
  useWalletClient: () => ({ data: undefined }),
  useReadContract: () => ({ data: undefined, isError: false, fetchStatus: "idle", refetch: vi.fn() }),
  useReadContracts: () => mocks.nextReadContracts(),
  useWriteContract: () => mocks.nextWriteHook(),
  useWaitForTransactionReceipt: ({ hash }: { hash?: `0x${string}` }) => {
    if (hash === mocks.state.approveHash) return { ...mocks.approveReceipt };
    if (hash === mocks.state.tradeHash) return { ...mocks.tradeReceipt };
    return { isLoading: false, isSuccess: false, isError: false, error: null };
  },
  useSwitchChain: () => ({ switchChain: vi.fn(), isPending: false }),
  usePublicClient: () => ({}),
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({ children }: { children?: ReactNode }) => children ?? null,
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "light" }),
}));

vi.mock("@/components/ui/TradingViewWidget", () => ({
  default: () => null,
}));

vi.mock("@/components/layout/Navbar", () => ({
  default: () => null,
}));

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { VaultSection } from "./InteractionClient";
import { stopRateLimitCleanup } from "@/lib/validation";

const POOL_ADDRESS = "0x2222222222222222222222222222222222222222";
const ASSET_ADDRESS = "0x3333333333333333333333333333333333333333";
const ORACLE_ADDRESS = "0x4444444444444444444444444444444444444444";
const BULL_ADDRESS = "0x5555555555555555555555555555555555555555";
const BEAR_ADDRESS = "0x6666666666666666666666666666666666666666";
const CREATOR_ADDRESS = "0x7777777777777777777777777777777777777777";

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function collectNodes<T>(root: { childNodes: unknown[] }, match: (node: unknown) => boolean): T[] {
  const results: T[] = [];
  const visit = (node: { childNodes?: unknown[] }) => {
    if (match(node)) results.push(node as T);
    for (const child of node.childNodes ?? []) {
      visit(child as { childNodes?: unknown[] });
    }
  };
  visit(root);
  return results;
}

function makeEvent(type: string) {
  return {
    type,
    bubbles: true,
    cancelable: true,
    stopPropagation: () => {},
    preventDefault: () => {},
  };
}

describe("VaultSection transaction hook isolation", () => {
  let container: InstanceType<typeof domGlobals.FakeElement> | null = null;
  let root: Root | null = null;
  let handlePoll: ReturnType<typeof vi.fn>;

  const basePoolData = {
    id: { id: POOL_ADDRESS },
    name: "ETH/USDC",
    asset_address: ASSET_ADDRESS,
    oracle_address: ORACLE_ADDRESS,
    current_price: 1,
    bull_reserve: BigInt("1000000000"),
    bear_reserve: BigInt("1000000000"),
    bull_token: { id: BULL_ADDRESS, fields: { symbol: "BULL", total_supply: BigInt("1000000000000000000000"), name: "Bull" } },
    bear_token: { id: BEAR_ADDRESS, fields: { symbol: "BEAR", total_supply: BigInt("1000000000000000000000"), name: "Bear" } },
    vault_creator: CREATOR_ADDRESS,
    creator_fee: 100,
    mint_fee: 200,
    burn_fee: 200,
    dev_fee: 100,
    bull_percentage: 50,
    bear_percentage: 50,
    chainId: 11155111,
  };

  const renderVault = async () => {
    mocks.beginRender();
    await act(async () => {
      root!.render(
        <VaultSection
          isBull={true}
          poolData={basePoolData}
          userTokens={BigInt("100000000000000000000")}
          price={1}
          value={100}
          symbol="BULL"
          connected={true}
          handlePoll={handlePoll}
          reserve={1000}
          supply={1000}
          tokenAddress={BULL_ADDRESS}
          baseDecimals={6}
          baseSymbol="USDC"
        />
      );
    });
  };

  const getBuyInput = () => {
    const inputs = collectNodes<InstanceType<typeof domGlobals.FakeHTMLInputElement>>(
      container!,
      (n) => n instanceof domGlobals.FakeHTMLInputElement
    );
    expect(inputs.length).toBe(2);
    return inputs[0];
  };

  const getSellInput = () => {
    const inputs = collectNodes<InstanceType<typeof domGlobals.FakeHTMLInputElement>>(
      container!,
      (n) => n instanceof domGlobals.FakeHTMLInputElement
    );
    expect(inputs.length).toBe(2);
    return inputs[1];
  };

  const getButtonByLabel = (fragment: string) => {
    const buttons = collectNodes<InstanceType<typeof domGlobals.FakeElement>>(
      container!,
      (n) => n instanceof domGlobals.FakeElement && n.localName === "button"
    );
    const match = buttons.find((button) => button.textContent.includes(fragment));
    expect(match).toBeDefined();
    return match!;
  };

  const setInputValue = async (
    input: InstanceType<typeof domGlobals.FakeHTMLInputElement>,
    value: string
  ) => {
    const setter = Object.getOwnPropertyDescriptor(
      domGlobals.FakeHTMLInputElement.prototype,
      "value"
    )!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(makeEvent("input"));
    });
  };

  const clickButton = async (button: InstanceType<typeof domGlobals.FakeElement>) => {
    await act(async () => {
      button.dispatchEvent(makeEvent("click"));
    });
  };

  beforeEach(() => {
    mocks.resetAll();
    handlePoll = vi.fn();
    container = domGlobals.doc.createElement("div");
    domGlobals.doc.body!.appendChild(container);
    root = createRoot(container as unknown as HTMLElement);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
    }
    if (container?.parentNode) {
      container.parentNode.removeChild(container);
    }
    root = null;
    container = null;
  });

  afterAll(() => {
    stopRateLimitCleanup();
    Object.assign(globalThis, domGlobals.previous);
  });

  it("approve -> buy waits for trade confirmation without premature success or input reset", async () => {
    const approveDeferred = createDeferred<`0x${string}`>();
    const tradeDeferred = createDeferred<`0x${string}`>();
    mocks.approveWrite.writeContractAsync.mockReturnValue(approveDeferred.promise);
    mocks.tradeWrite.writeContractAsync.mockReturnValue(tradeDeferred.promise);

    await renderVault();
    await setInputValue(getBuyInput(), "10");
    await clickButton(getButtonByLabel("Buy BULL Tokens"));

    expect(mocks.approveWrite.writeContractAsync).toHaveBeenCalledTimes(1);
    expect(mocks.approveWrite.writeContractAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        address: ASSET_ADDRESS,
        functionName: "approve",
        args: [BULL_ADDRESS, BigInt("10000000")],
        chainId: 11155111,
      })
    );
    expect(mocks.tradeWrite.writeContractAsync).not.toHaveBeenCalled();

    // Wallet submits approval -> mining on-chain
    mocks.approveWrite.data = mocks.state.approveHash;
    mocks.approveReceipt.isLoading = true;
    await act(async () => {
      approveDeferred.resolve(mocks.state.approveHash);
      await approveDeferred.promise;
    });
    await renderVault();

    expect(getBuyInput().disabled).toBe(true);
    expect(mocks.toast.loading).toHaveBeenCalledWith(
      "Waiting for approval confirmation...",
      expect.objectContaining({ id: "toast-1" })
    );

    // Approval confirms while trade receipt is STILL pending/unconfirmed
    mocks.approveReceipt.isLoading = false;
    mocks.approveReceipt.isSuccess = true;
    await renderVault();

    expect(mocks.approveWrite.reset).toHaveBeenCalledTimes(1);
    expect(mocks.toast.success).toHaveBeenCalledWith(
      "Approval confirmed. Submitting buy transaction...",
      expect.objectContaining({ id: "toast-1" })
    );
    expect(mocks.toast.success).not.toHaveBeenCalledWith(
      "BULL buy confirmed on-chain.",
      expect.anything()
    );
    expect(mocks.toast.success).not.toHaveBeenCalledWith("BULL buy confirmed on-chain.");
    expect(mocks.tradeWrite.writeContractAsync).toHaveBeenCalledTimes(1);
    expect(mocks.tradeWrite.writeContractAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        address: BULL_ADDRESS,
        functionName: "buy",
        args: [mocks.state.address, BigInt("10000000")],
        chainId: 11155111,
      })
    );
    expect(getBuyInput().value).toBe("10");
    expect(handlePoll).not.toHaveBeenCalled();

    // Wallet submits trade -> mining on-chain; must stay locked without prematurely succeeding
    mocks.tradeWrite.data = mocks.state.tradeHash;
    mocks.tradeReceipt.isLoading = true;
    await act(async () => {
      tradeDeferred.resolve(mocks.state.tradeHash);
      await tradeDeferred.promise;
    });
    await renderVault();

    expect(getBuyInput().disabled).toBe(true);
    expect(getBuyInput().value).toBe("10");
    expect(handlePoll).not.toHaveBeenCalled();
    expect(mocks.toast.loading).toHaveBeenCalledWith(
      "Waiting for on-chain confirmation...",
      expect.objectContaining({ id: "toast-2" })
    );

    // Trade receipt confirms on-chain
    mocks.tradeReceipt.isLoading = false;
    mocks.tradeReceipt.isSuccess = true;
    await renderVault();

    expect(mocks.toast.success).toHaveBeenCalledWith(
      "BULL buy confirmed on-chain.",
      expect.objectContaining({ id: "toast-2" })
    );
    expect(mocks.tradeWrite.reset).toHaveBeenCalledTimes(1);
    expect(getBuyInput().value).toBe("");
    expect(getBuyInput().disabled).toBe(false);
    expect(handlePoll).toHaveBeenCalledTimes(1);
  });

  it("stale or prior approval confirmation does not prematurely confirm or clear a subsequent sell", async () => {
    const approveDeferred = createDeferred<`0x${string}`>();
    const buyDeferred = createDeferred<`0x${string}`>();
    const sellDeferred = createDeferred<`0x${string}`>();
    mocks.approveWrite.writeContractAsync.mockReturnValue(approveDeferred.promise);
    mocks.tradeWrite.writeContractAsync
      .mockReturnValueOnce(buyDeferred.promise)
      .mockReturnValueOnce(sellDeferred.promise);

    await renderVault();

    // Run approve -> buy first and intentionally keep approveReceipt.isSuccess = true to model
    // an already-confirmed/stale approval receipt on the approve hook.
    await setInputValue(getBuyInput(), "10");
    await clickButton(getButtonByLabel("Buy BULL Tokens"));

    mocks.approveWrite.data = mocks.state.approveHash;
    await act(async () => {
      approveDeferred.resolve(mocks.state.approveHash);
      await approveDeferred.promise;
    });
    mocks.approveReceipt.isSuccess = true;
    await renderVault();

    mocks.tradeWrite.data = mocks.state.tradeHash;
    await act(async () => {
      buyDeferred.resolve(mocks.state.tradeHash);
      await buyDeferred.promise;
    });
    mocks.tradeReceipt.isSuccess = true;
    await renderVault();
    expect(handlePoll).toHaveBeenCalledTimes(1);

    // Force approve hook to still hold a confirmed approval hash while starting a sell to prove
    // stale approval confirmation state cannot prematurely confirm or clear a trade.
    mocks.approveWrite.data = mocks.state.approveHash;
    mocks.approveReceipt.isSuccess = true;
    mocks.tradeReceipt.isSuccess = false;
    mocks.tradeReceipt.isLoading = false;
    mocks.toast.success.mockClear();

    // Initiate sell while approveReceipt still reports isSuccess = true
    await setInputValue(getSellInput(), "5");
    await clickButton(getButtonByLabel("Sell BULL Tokens"));

    expect(mocks.tradeWrite.writeContractAsync).toHaveBeenCalledTimes(2);
    expect(mocks.tradeWrite.writeContractAsync).toHaveBeenLastCalledWith(
      expect.objectContaining({
        address: BULL_ADDRESS,
        functionName: "sell",
        args: [BigInt("5000000000000000000")],
        chainId: 11155111,
      })
    );

    // Re-render before sell receipt mines: must NOT trigger premature sell success or input reset
    mocks.tradeWrite.data = mocks.state.tradeHash;
    mocks.tradeReceipt.isLoading = true;
    await act(async () => {
      sellDeferred.resolve(mocks.state.tradeHash);
      await sellDeferred.promise;
    });
    await renderVault();

    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(getSellInput().value).toBe("5");
    expect(getSellInput().disabled).toBe(true);
    expect(handlePoll).toHaveBeenCalledTimes(1);

    // Trade receipt confirms -> sell toast, input reset, trade reset, and poll fire once
    mocks.tradeReceipt.isLoading = false;
    mocks.tradeReceipt.isSuccess = true;
    await renderVault();

    expect(mocks.toast.success).toHaveBeenCalledWith(
      "BULL sell confirmed on-chain.",
      expect.objectContaining({ id: "toast-3" })
    );
    expect(getSellInput().value).toBe("");
    expect(getSellInput().disabled).toBe(false);
    expect(mocks.tradeWrite.reset).toHaveBeenCalledTimes(2);
    expect(handlePoll).toHaveBeenCalledTimes(2);
  });

  it("resets trade hook and unlocks UI when post-approval trade write is rejected in wallet", async () => {
    const approveDeferred = createDeferred<`0x${string}`>();
    const tradeDeferred = createDeferred<`0x${string}`>();
    mocks.approveWrite.writeContractAsync.mockReturnValue(approveDeferred.promise);
    mocks.tradeWrite.writeContractAsync.mockReturnValue(tradeDeferred.promise);

    await renderVault();
    await setInputValue(getBuyInput(), "10");
    await clickButton(getButtonByLabel("Buy BULL Tokens"));

    mocks.approveWrite.data = mocks.state.approveHash;
    await act(async () => {
      approveDeferred.resolve(mocks.state.approveHash);
      await approveDeferred.promise;
    });
    mocks.approveReceipt.isSuccess = true;
    await renderVault();

    expect(mocks.tradeWrite.writeContractAsync).toHaveBeenCalledTimes(1);
    mocks.toast.success.mockClear();

    // User rejects trade signature in wallet
    await act(async () => {
      tradeDeferred.reject({ code: 4001, message: "User rejected the request." });
      await tradeDeferred.promise.catch(() => {});
    });
    await renderVault();

    expect(mocks.tradeWrite.reset).toHaveBeenCalledTimes(1);
    expect(mocks.toast.info).toHaveBeenCalledWith(
      "Transaction cancelled in wallet.",
      expect.objectContaining({ id: "toast-2" })
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(getBuyInput().disabled).toBe(false);
    expect(getBuyInput().value).toBe("10");
    expect(handlePoll).not.toHaveBeenCalled();
  });

  it("resets trade hook and unlocks UI when post-approval trade receipt reverts on-chain", async () => {
    const approveDeferred = createDeferred<`0x${string}`>();
    const tradeDeferred = createDeferred<`0x${string}`>();
    mocks.approveWrite.writeContractAsync.mockReturnValue(approveDeferred.promise);
    mocks.tradeWrite.writeContractAsync.mockReturnValue(tradeDeferred.promise);

    await renderVault();
    await setInputValue(getBuyInput(), "10");
    await clickButton(getButtonByLabel("Buy BULL Tokens"));

    mocks.approveWrite.data = mocks.state.approveHash;
    await act(async () => {
      approveDeferred.resolve(mocks.state.approveHash);
      await approveDeferred.promise;
    });
    mocks.approveReceipt.isSuccess = true;
    await renderVault();

    mocks.tradeWrite.data = mocks.state.tradeHash;
    mocks.tradeReceipt.isLoading = true;
    await act(async () => {
      tradeDeferred.resolve(mocks.state.tradeHash);
      await tradeDeferred.promise;
    });
    await renderVault();
    mocks.toast.success.mockClear();

    // Trade tx reverts on-chain
    mocks.tradeReceipt.isLoading = false;
    mocks.tradeReceipt.isError = true;
    mocks.tradeReceipt.error = new Error("Buy execution reverted");
    await renderVault();

    expect(mocks.tradeWrite.reset).toHaveBeenCalledTimes(1);
    expect(mocks.toast.error).toHaveBeenCalledWith(
      "Buy execution reverted",
      expect.objectContaining({ id: "toast-2" })
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(getBuyInput().disabled).toBe(false);
    expect(getBuyInput().value).toBe("10");
    expect(handlePoll).not.toHaveBeenCalled();
  });

  it("does not trigger trade and unlocks UI when approval is rejected or reverts", async () => {
    // 1. User rejects approval write
    const approveRejectDeferred = createDeferred<`0x${string}`>();
    mocks.approveWrite.writeContractAsync.mockReturnValueOnce(approveRejectDeferred.promise);

    await renderVault();
    await setInputValue(getBuyInput(), "10");
    await clickButton(getButtonByLabel("Buy BULL Tokens"));

    await act(async () => {
      approveRejectDeferred.reject({ code: 4001, message: "User rejected the request." });
      await approveRejectDeferred.promise.catch(() => {});
    });
    await renderVault();

    expect(mocks.tradeWrite.writeContractAsync).not.toHaveBeenCalled();
    expect(mocks.approveWrite.reset).toHaveBeenCalledTimes(1);
    expect(mocks.toast.info).toHaveBeenCalledWith(
      "Approval cancelled in wallet.",
      expect.objectContaining({ id: "toast-1" })
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(getBuyInput().disabled).toBe(false);

    // 2. Approval receipt reverts on-chain
    const approveRevertDeferred = createDeferred<`0x${string}`>();
    mocks.approveWrite.writeContractAsync.mockReturnValueOnce(approveRevertDeferred.promise);

    await clickButton(getButtonByLabel("Buy BULL Tokens"));
    mocks.approveWrite.data = mocks.state.approveHash;
    mocks.approveReceipt.isLoading = true;
    await act(async () => {
      approveRevertDeferred.resolve(mocks.state.approveHash);
      await approveRevertDeferred.promise;
    });
    await renderVault();
    expect(getBuyInput().disabled).toBe(true);

    mocks.approveReceipt.isLoading = false;
    mocks.approveReceipt.isError = true;
    mocks.approveReceipt.error = new Error("ERC20 approve reverted");
    await renderVault();

    expect(mocks.tradeWrite.writeContractAsync).not.toHaveBeenCalled();
    expect(mocks.approveWrite.reset).toHaveBeenCalledTimes(2);
    expect(mocks.toast.error).toHaveBeenCalledWith(
      "ERC20 approve reverted",
      expect.objectContaining({ id: "toast-2" })
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(getBuyInput().disabled).toBe(false);
    expect(handlePoll).not.toHaveBeenCalled();
  });
});
