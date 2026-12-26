"use client";

import { useState, type FormEvent, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { isAddress } from "viem";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface OracleAddressDialogProps {
  onClose: () => void;
  returnFocus: RefObject<HTMLButtonElement | null>;
}

export default function OracleAddressDialog({ onClose, returnFocus }: OracleAddressDialogProps) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const address = value.trim();
  const valid = isAddress(address);
  const showError = address.length > 0 && !valid;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid) return;

    onClose();
    router.push(`/submitPrice?id=${address}`);
  }

  return (
    <Dialog defaultOpen onOpenChange={onClose}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto rounded-2xl text-foreground sm:max-w-md"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus.current?.focus();
        }}
      >
        <DialogHeader className="pr-5 text-left">
          <DialogTitle>View oracle</DialogTitle>
          <DialogDescription>Enter a Karma oracle contract address to view its details.</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-2">
            <label htmlFor="oracle-address" className="text-sm font-medium">Contract address</label>
            <Input
              id="oracle-address"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder="0x..."
              spellCheck={false}
              autoCapitalize="none"
              aria-invalid={showError}
              aria-describedby={showError ? "oracle-address-error" : undefined}
              className="h-11 font-mono text-base focus-visible:ring-amber-500"
            />
            {showError && (
              <p id="oracle-address-error" role="alert" className="text-sm text-rose-700 dark:text-rose-400">
                Enter a valid EVM address starting with 0x.
              </p>
            )}
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="secondary" className="h-11">Cancel</Button>
            </DialogClose>
            <Button
              type="submit"
              disabled={!valid}
              className="h-11 bg-amber-700 text-white hover:bg-amber-800 dark:bg-amber-400 dark:text-stone-950 dark:hover:bg-amber-300"
            >
              View oracle
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
