"use client";
import { Activity, useState, type ReactNode } from "react";

/**
 * Mounts a tab on its first visit and then keeps it, hidden, while another tab is open,
 * so its filters, unsaved drafts and running work survive. Effects stop while hidden.
 */
export function KeepAliveTab({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active);
  if (active && !visited) setVisited(true);
  if (!visited) return null;
  return <Activity mode={active ? "visible" : "hidden"}>{children}</Activity>;
}
