"use client";

import Link from "next/link";
import React, { useState, useEffect } from "react";
import Image from "next/image";
import { ChevronRight, Menu, X } from "lucide-react";
import { ModeToggle } from "../darkModeToggle";
import { SettingsButton } from "./SettingsButton";
import WalletButton from "../ui/walletButton";
import { cn } from "@/lib/utils";
import { usePathname, useRouter } from "next/navigation";
import { isAddress } from "viem";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface NavbarProps {
  className?: string;
}

const Navbar: React.FC<NavbarProps> = ({ className = "" }) => {
  const pathname = usePathname();
  const router = useRouter();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isOracleModalOpen, setIsOracleModalOpen] = useState(false);
  const [oracleAddress, setOracleAddress] = useState("");

  useEffect(() => {
    setIsMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!isMenuOpen) return;

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIsMenuOpen(false);
    };

    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [isMenuOpen]);

  const handleOracleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const address = oracleAddress.trim();

    if (!address) {
      toast.error("Please enter an oracle address.");
      return;
    }

    if (!isAddress(address)) {
      toast.error("Invalid oracle address format.");
      return;
    }

    setIsOracleModalOpen(false);
    setOracleAddress("");
    router.push(`/submitPrice?id=${encodeURIComponent(address)}`);
  };

  const navItems = [
    {
      name: "Explore",
      description: "Browse active oracle pools",
      href: "/explorePools",
      emoji: "🧭",
    },
    {
      name: "Create",
      description: "Launch a new oracle pool",
      href: "/createPool",
      emoji: "✨",
    },
    {
      name: "Submit Price",
      description: "Report on-chain market prices",
      href: "/submitPrice",
      emoji: "📈",
    },
    {
      name: "Portfolio",
      description: "Track positions & history",
      href: "/portfolio",
      emoji: "💼",
    },
  ];

  return (
    <>
      <header className={cn("justify-between z-50", className)}>
        <div className="mx-auto flex items-center justify-between relative dark:bg-[#0f1219] px-5 py-2.5">
          {/* Logo */}
          <div className="flex-shrink-0">
            <Link href="/" onClick={() => setIsMenuOpen(false)}>
              <div className="text-center">
                <Image
                  src="/logo.png"
                  alt="Karma Protocol bull and bear logo"
                  width={64}
                  height={64}
                  className="rounded-lg bg-[#fdfcee] p-1"
                  priority
                />
              </div>
            </Link>
          </div>

          {/* Right Side Controls (Desktop & Mobile) */}
          <div className="flex items-center gap-2.5">
            <SettingsButton />
            <ModeToggle />
            <button
              type="button"
              aria-label={isMenuOpen ? "Close navigation menu" : "Open navigation menu"}
              aria-expanded={isMenuOpen}
              aria-controls="navigation-drawer"
              onClick={() => setIsMenuOpen((open) => !open)}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-stone-300 bg-[#faf8f5] text-stone-800 transition-colors hover:border-amber-500 hover:text-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 dark:border-stone-700 dark:bg-[#161924] dark:text-stone-100 dark:hover:border-amber-400 dark:hover:text-amber-400"
            >
              {isMenuOpen ? <X size={21} /> : <Menu size={21} />}
            </button>
          </div>
        </div>
      </header>

      {/* Slide-over Navigation Drawer (Desktop & Mobile) */}
      {isMenuOpen && (
        <div className="fixed inset-0 z-[100] font-sans">
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setIsMenuOpen(false)}
            className="fixed inset-0 h-dvh w-screen bg-black/50 backdrop-blur-sm"
          />
          <aside
            id="navigation-drawer"
            className="fixed right-0 top-0 flex h-dvh w-[340px] max-w-[90vw] flex-col border-l border-stone-200 bg-[#fcfaf6] shadow-2xl dark:border-stone-800 dark:bg-[#0f1219]"
          >
            {/* Drawer Header */}
            <div className="flex shrink-0 items-center justify-between border-b border-stone-200 px-5 py-4 dark:border-stone-800">
              <Link
                href="/"
                onClick={() => setIsMenuOpen(false)}
                className="flex items-center gap-3"
              >
                <Image
                  src="/logo.png"
                  alt="Karma Protocol logo"
                  width={38}
                  height={38}
                  className="rounded-lg bg-[#fdfcee] p-0.5 ring-1 ring-stone-200 dark:ring-stone-700"
                />
                <div className="leading-tight">
                  <p className="text-base font-bold tracking-tight text-stone-950 dark:text-white">
                    Karma Protocol
                  </p>
                  <p className="text-xs font-medium text-stone-600 dark:text-stone-400">
                    On-chain Oracle
                  </p>
                </div>
              </Link>
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setIsMenuOpen(false)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-stone-300 bg-white text-stone-800 transition-colors hover:border-amber-500 hover:text-amber-600 dark:border-stone-700 dark:bg-[#161924] dark:text-stone-200 dark:hover:border-amber-400 dark:hover:text-amber-400"
              >
                <X size={18} />
              </button>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto px-4 py-5">
              <p className="px-2 pb-2.5 text-[11px] font-bold uppercase tracking-widest text-stone-500 dark:text-stone-400">
                Menu
              </p>
              <nav aria-label="Main navigation" className="space-y-2">
                {navItems.map((item) => {
                  const isActive = pathname.startsWith(item.href);

                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={isActive ? "page" : undefined}
                      onClick={() => setIsMenuOpen(false)}
                      className={cn(
                        "group flex items-center justify-between rounded-xl px-3.5 py-3 transition-all",
                        isActive
                          ? "bg-amber-500/15 ring-1 ring-amber-500/40 dark:bg-amber-500/15 dark:ring-amber-400/40"
                          : "bg-white/60 hover:bg-stone-200/70 dark:bg-[#161924]/60 dark:hover:bg-[#1e2230]",
                      )}
                    >
                      <div className="flex items-center gap-3.5">
                        <span
                          aria-hidden="true"
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-stone-200 bg-white text-lg shadow-sm dark:border-stone-700 dark:bg-[#0f1219]"
                        >
                          {item.emoji}
                        </span>
                        <div className="leading-tight">
                          <p
                            className={cn(
                              "text-[15px] font-semibold tracking-tight",
                              isActive
                                ? "text-amber-900 dark:text-amber-300"
                                : "text-stone-900 dark:text-stone-100",
                            )}
                          >
                            {item.name}
                          </p>
                          <p className="mt-0.5 text-xs font-medium text-stone-600 dark:text-stone-400">
                            {item.description}
                          </p>
                        </div>
                      </div>
                      <ChevronRight
                        size={16}
                        className={cn(
                          "shrink-0 transition-transform group-hover:translate-x-0.5",
                          isActive
                            ? "text-amber-700 dark:text-amber-400"
                            : "text-stone-500 group-hover:text-stone-900 dark:text-stone-400 dark:group-hover:text-white",
                        )}
                      />
                    </Link>
                  );
                })}
              </nav>

              <div className="my-5 border-t border-stone-200 dark:border-stone-800" />

              <p className="px-2 pb-2.5 text-[11px] font-bold uppercase tracking-widest text-stone-500 dark:text-stone-400">
                Quick Action
              </p>
              <button
                type="button"
                onClick={() => {
                  setIsMenuOpen(false);
                  setIsOracleModalOpen(true);
                }}
                className="group flex w-full items-center justify-between rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-3 text-left transition-colors hover:border-amber-500/60 hover:bg-amber-500/15 dark:border-amber-400/25 dark:bg-amber-500/10 dark:hover:border-amber-400/50"
              >
                <div className="flex items-center gap-3.5">
                  <span
                    aria-hidden="true"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-500/20 text-lg"
                  >
                    🔗
                  </span>
                  <div className="leading-tight">
                    <p className="text-[15px] font-semibold tracking-tight text-stone-950 dark:text-stone-100">
                      Use Oracle by Address
                    </p>
                    <p className="mt-0.5 text-xs font-medium text-stone-600 dark:text-stone-400">
                      Lookup any contract directly
                    </p>
                  </div>
                </div>
                <ChevronRight
                  size={16}
                  className="shrink-0 text-amber-700 transition-transform group-hover:translate-x-0.5 dark:text-amber-400"
                />
              </button>

              {/* Connect Wallet */}
              <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-stone-200 bg-white px-3.5 py-3 shadow-sm dark:border-stone-800 dark:bg-[#161924]">
                <div className="flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-stone-100 text-lg dark:bg-[#0f1219]"
                  >
                    👛
                  </span>
                  <div className="leading-tight">
                    <p className="text-[15px] font-semibold tracking-tight text-stone-950 dark:text-stone-100">
                      Wallet
                    </p>
                    <p className="mt-0.5 text-xs font-medium text-stone-600 dark:text-stone-400">
                      Connect to interact
                    </p>
                  </div>
                </div>
                <div className="shrink-0 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-sm font-semibold text-amber-900 shadow-sm transition-colors hover:border-amber-500 hover:bg-amber-500/25 dark:border-amber-400/40 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/25">
                  <WalletButton showNetworkStatus={false} />
                </div>
              </div>
            </div>
          </aside>
        </div>
      )}

      <Dialog open={isOracleModalOpen} onOpenChange={setIsOracleModalOpen}>
        <DialogContent className="border-stone-700 bg-[#1c1917] text-white sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Use Oracle</DialogTitle>
            <DialogDescription className="text-stone-300">
              Enter a Karma Oracle contract address to view its details.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleOracleSubmit} className="space-y-4">
            <div>
              <label htmlFor="oracle-address" className="mb-2 block text-sm font-medium text-stone-300">
                Karma Oracle Address
              </label>
              <input
                id="oracle-address"
                type="text"
                value={oracleAddress}
                onChange={(event) => setOracleAddress(event.target.value)}
                placeholder="0x..."
                className="w-full rounded-lg border border-stone-600 bg-stone-800 px-4 py-3 text-stone-100 outline-none transition-colors placeholder:text-stone-500 focus:border-amber-500 focus:ring-2 focus:ring-amber-500/30"
              />
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setIsOracleModalOpen(false)}
                className="flex-1 rounded-lg bg-stone-800 px-4 py-3 text-sm font-medium text-stone-300 transition-colors hover:bg-stone-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 rounded-lg bg-amber-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-amber-500"
              >
                Go to Oracle
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
};

export default Navbar;