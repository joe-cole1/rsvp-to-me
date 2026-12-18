// Task d2b41b29: locking a poll could be saved and still be reported as a failure.
//
// Root cause: the activity log's actor name was looked up after the poll was written, as an
// argument to logActivity(). The .catch() on logActivity() cannot catch an error thrown
// while its arguments are evaluated, so the action threw and never refreshed the page.
// Creating a poll and deleting an option had the same flaw before this task.
//
// Fix: the lookup is part of the best-effort activity step that the .catch() covers.
import "@/tests/helpers/english-request-locale";
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  user: vi.fn(),
  pollUpdate: vi.fn(),
  pollCreate: vi.fn(),
  optionDelete: vi.fn(),
  logActivity: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("@/lib/db", () => {
  const db = {
    user: { findUnique: m.user },
    event: { findUnique: async () => ({ id: "e1", slug: "party", hostId: "host", coHosts: [] }) },
    poll: {
      findUnique: async () => ({ id: "p1", eventId: "e1", question: "Dinner?" }),
      update: m.pollUpdate,
      create: m.pollCreate,
    },
    pollOption: {
      findFirst: async () => ({ id: "o1", text: "Pizza" }),
      findUnique: async () => ({ id: "o1", text: "Pizza" }),
      delete: m.optionDelete,
      createMany: async () => ({ count: 2 }),
    },
  };
  return { db: { ...db, $transaction: (run: (tx: typeof db) => unknown) => run(db) } };
});
vi.mock("@/lib/session", () => ({
  getSession: async () => ({ userId: "host", email: "host@example.test", role: "HOST" }),
}));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: async () => {} }));
vi.mock("@/lib/activity", () => ({ logActivity: m.logActivity, iconLabel: () => "" }));
vi.mock("next/cache", () => ({ revalidatePath: m.revalidatePath }));

import { createPoll, deletePollOption, updatePollSettings } from "@/app/actions/event/polls";

const ACTIONS = [
  ["locking a poll", () => updatePollSettings("p1", { locked: true }), m.pollUpdate],
  [
    "creating a poll",
    () => createPoll("e1", "Dinner?", ["Pizza", "Pasta"], false, false),
    m.pollCreate,
  ],
  ["deleting an option", () => deletePollOption("p1", "o1"), m.optionDelete],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  m.pollCreate.mockResolvedValue({ id: "p1" });
  m.logActivity.mockResolvedValue(undefined);
});

it.each(ACTIONS)("reports %s as saved when the actor lookup fails", async (_name, act, write) => {
  const logged = vi.spyOn(console, "warn").mockImplementation(() => {});
  m.user.mockRejectedValue(new Error("connection lost"));
  await expect(act()).resolves.toMatchObject({ success: true });
  expect(write).toHaveBeenCalledTimes(1);
  expect(m.revalidatePath).toHaveBeenCalledWith("/e/party");
  expect(logged).toHaveBeenCalled();
  logged.mockRestore();
});

it.each(ACTIONS)("still names the host in the activity log after %s", async (_name, act) => {
  m.user.mockResolvedValue({ name: null, email: "hank@example.test" });
  await act();
  expect(m.logActivity.mock.calls[0][3]).toBe("hank");
});
