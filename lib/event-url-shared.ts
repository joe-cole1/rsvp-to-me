import { z } from "zod";
import { EVENT_SLUG_MAX_LENGTH, EVENT_SLUG_PATTERN } from "@/lib/event-slug";

export { retainsRandomCode } from "@/lib/event-slug";

export const EventSlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(EVENT_SLUG_MAX_LENGTH)
  .regex(EVENT_SLUG_PATTERN);

const EventVisibilitySchema = z.enum(["PUBLIC", "UNLISTED", "PRIVATE"]);
export type EventVisibility = z.infer<typeof EventVisibilitySchema>;

export const SaveEventUrlSchema = z.object({
  expectedSlug: EventSlugSchema,
  expectedVisibility: EventVisibilitySchema,
  slug: EventSlugSchema,
  visibility: EventVisibilitySchema,
  generatedProof: z.string().max(200).optional(),
  allowGuessable: z.boolean().default(false),
  confirmLinkChange: z.boolean().default(false),
});
export type SaveEventUrlInput = z.input<typeof SaveEventUrlSchema>;
type EventUrlFailure = "invalid" | "taken" | "stale" | "confirmChange" | "confirmGuessable";

export type SaveEventUrlResult =
  | { success: true; slug: string; visibility: EventVisibility; randomCode: string | null }
  | { success: false; error: EventUrlFailure };
