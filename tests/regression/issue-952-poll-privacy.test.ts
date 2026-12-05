// #952 (2026-12): poll names were hidden only while rendering, so restricted
// identities still crossed the RSC client boundary. Poll activity also bypassed
// guest-list identity filtering. Assert the serialized boundary, not the DOM.
import { describe, expect, it } from "vitest";
import { canViewActivity, stripHostOnlyEventData, type GuestListViewer } from "@/lib/guestList";

const anonymous: GuestListViewer = {
  isHost: false,
  isLoggedInGuest: false,
  hasValidToken: false,
};
const viewers = [
  { label: "visitor", viewer: anonymous, isGuest: false },
  { label: "account guest", viewer: { ...anonymous, isLoggedInGuest: true }, isGuest: true },
  { label: "token guest", viewer: { ...anonymous, hasValidToken: true }, isGuest: true },
  { label: "organizer", viewer: { ...anonymous, isHost: true }, isGuest: true },
];
const pollActivities = ["poll_vote", "poll_vote_retracted", "poll_option_add"];

function eventPayload(guestListVis: string, hideVoters: boolean) {
  return {
    guestListVis,
    host: { email: "host@example.com" },
    coHosts: [],
    rsvps: [],
    polls: [
      {
        id: "poll",
        hideVoters,
        question: "Dinner?",
        options: [
          {
            id: "option",
            text: "Pizza",
            creatorName: "Restricted creator",
            votes: [
              { id: "mine", voterName: "My name", isMine: true },
              { id: "other", voterName: "Restricted voter", isMine: false },
              { id: "legacy", voterName: "Legacy voter" },
            ],
          },
        ],
      },
    ],
    activityEvents: [
      ...pollActivities.map((type) => ({
        type,
        actorName: "Restricted actor",
        pollId: "poll" as string | null,
        poll: { hideVoters } as { hideVoters: boolean } | null,
      })),
      { type: "poll_create", actorName: "Host", pollId: null, poll: null },
    ].map((row, index) => ({
      id: `activity-${index}`,
      detail: `poll activity ${index}`,
      createdAt: new Date("2026-12-01T12:00:00Z"),
      ...row,
    })),
  };
}

describe.each(viewers)("#952 poll payload for $label", ({ viewer, isGuest }) => {
  it.each(["ALL", "GUESTS_ONLY", "HOST_ONLY"])(
    "%s respects names and activity visibility",
    (vis) => {
      for (const hideVoters of [false, true]) {
        const input = eventPayload(vis, hideVoters);
        const snapshot = structuredClone(input);
        const output = stripHostOnlyEventData(input, viewer);
        const serialized = JSON.stringify(output);
        const canSeeList = viewer.isHost || vis === "ALL" || (vis === "GUESTS_ONLY" && isGuest);
        const canSeePollNames = viewer.isHost || (!hideVoters && canSeeList);
        const option = output.polls[0].options[0];

        expect(serialized.includes("Restricted creator")).toBe(canSeePollNames);
        expect(serialized.includes("Restricted voter")).toBe(canSeePollNames);
        expect(serialized.includes("Legacy voter")).toBe(canSeePollNames);
        expect(option.creatorName).toBe(canSeePollNames ? "Restricted creator" : null);
        expect(option.votes.map((vote) => vote.voterName)).toEqual([
          "My name",
          canSeePollNames ? "Restricted voter" : "",
          canSeePollNames ? "Legacy voter" : "",
        ]);
        expect(option.votes.map((vote) => vote.id)).toEqual(["mine", "other", "legacy"]);
        expect(option.text).toBe("Pizza");
        expect(output.polls[0].question).toBe("Dinner?");
        // #980: guests also lose vote activity, and write-in authors, while the
        // poll hides its voters.
        expect(
          output.activityEvents.map((activity) => [activity.type, activity.actorName])
        ).toEqual(
          viewer.isHost || (canSeeList && !hideVoters)
            ? [...pollActivities.map((type) => [type, "Restricted actor"]), ["poll_create", "Host"]]
            : canSeeList
              ? [
                  ["poll_option_add", null],
                  ["poll_create", "Host"],
                ]
              : [["poll_create", "Host"]]
        );
        expect(serialized.includes("Restricted actor")).toBe(canSeePollNames);
        expect(serialized).not.toContain("pollId");
        for (const type of pollActivities) {
          expect(canViewActivity(type, vis, viewer)).toBe(canSeeList);
        }
        expect(input).toEqual(snapshot);
        if (viewer.isHost) {
          // Hosts keep every row; only the internal poll link is dropped.
          const { activityEvents, ...rest } = output;
          const { activityEvents: inputActivity, ...inputRest } = input;
          expect(rest).toEqual(inputRest);
          expect(activityEvents).toEqual(
            inputActivity.map(({ id, type, actorName, detail, createdAt }) => ({
              id,
              type,
              actorName,
              detail,
              createdAt,
            }))
          );
        }
      }
    }
  );
});

it("#952 preserves events with no polls and nullable creator names", () => {
  const { polls, ...withoutPolls } = eventPayload("ALL", false);
  expect(stripHostOnlyEventData(withoutPolls, anonymous)).not.toHaveProperty("polls");
  expect(stripHostOnlyEventData({ ...withoutPolls, polls: [] }, anonymous).polls).toEqual([]);
  const poll = polls[0];
  const output = stripHostOnlyEventData(
    {
      ...withoutPolls,
      polls: [{ ...poll, options: [{ ...poll.options[0], creatorName: null }] }],
    },
    anonymous
  );
  expect(output.polls[0].options[0].creatorName).toBeNull();
});
