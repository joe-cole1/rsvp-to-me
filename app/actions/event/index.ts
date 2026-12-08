// Barrel for the event server actions, split from the former 2.2k-line
// app/actions/event.ts into feature modules (L-3, security audit 2026-07).
// Keeps the historical "@/app/actions/event" import path working unchanged for
// app code and tests. Deliberately NOT a "use server" file: it re-exports
// types, and the authz helpers in ./shared must stay un-invocable.
export {
  verifyEventPassword,
  addRSVP,
  requestRsvpVerification,
  verifyRsvpVerification,
  updateRSVP,
  updateRsvpAsHost,
  deleteRsvpAsHost,
  deleteDormantRsvps,
  approveRsvp,
  declineRsvp,
} from "./rsvp";
export { checkInRsvp, undoCheckIn, addWalkIn } from "./checkins";
export {
  addRsvpField,
  updateRsvpField,
  deleteRsvpField,
  reorderRsvpFields,
  getRsvpFieldAnswers,
  submitQuestionnaireResponse,
} from "./rsvpFields";
export {
  deleteInvitationAsHost,
  inviteFriendAsGuest,
  previewGuestInvitations,
  sendGuestInvitations,
} from "./invites";
export {
  sendBlast,
  sendSmsBlast,
  sendTelegramBlast,
  addEventUpdate,
  deleteEventUpdate,
} from "./blasts";
export {
  createPoll,
  deletePoll,
  castVote,
  addPollOption,
  updatePollSettings,
  deletePollOption,
} from "./polls";
export { addPotluckItem, removePotluckItem, claimPotluckItem, unclaimPotluckItem } from "./potluck";
export { addComment, deleteComment } from "./comments";
export {
  addCoHost,
  removeCoHost,
  updateCoHostDisplayName,
  cancelCoHostInvitation,
  getPendingCoHostInvitations,
} from "./cohosts";
export {
  addInfoSection,
  updateInfoSection,
  removeInfoSection,
  reorderInfoSections,
} from "./infoSections";
export {
  saveEventField,
  saveEventLocation,
  saveEventTheme,
  saveEventSettings,
  saveEventDates,
  saveCoverImage,
  removeCoverImage,
  getActiveThemePresets,
  deleteEvent,
} from "./settings";
export {
  getDashboardEvents,
  getDashboardInvites,
  getDashboardActivity,
  deleteActivityEvent,
} from "./dashboard";
export { getEventEmailPreview, sendEventEmailTest, getEventEmailTemplates } from "./emails";
export { previewEventUrl, saveEventUrl } from "./urls";
export type { DashboardEvent, DashboardInvite, DashboardActivity } from "./types";
