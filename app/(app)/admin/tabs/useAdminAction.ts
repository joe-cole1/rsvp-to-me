"use client";
import { useTransition } from "react";
import type { SetAdminFeedback } from "./types";

/** Run one admin action: clear the last message, then report a failure in the toast. */
export function useAdminAction(setFeedback: SetAdminFeedback) {
  const [isPending, startTransition] = useTransition();
  const run = (work: () => Promise<void>, failed: string) => {
    setFeedback(null);
    startTransition(async () => {
      try {
        await work();
      } catch (err) {
        setFeedback({ type: "error", message: err instanceof Error ? err.message : failed });
      }
    });
  };
  return [isPending, run] as const;
}
