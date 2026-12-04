// Every Google Meet DOM detail lives here. Meet changes its UI without notice:
// when the bot stops working, this is the file to update (verify in the noVNC view).

export const selectors = {
  nameInput: 'input[aria-label="Your name"], input[placeholder="Your name"]',
  joinButtons: ["Ask to join", "Join now", "Join anyway"],
  continueWithoutDevices: "Continue without microphone and camera",
  // Some guest sessions get a chooser before the name field.
  continueAsGuest: "Continue as guest",
  micOff:
    'div[role="button"][aria-label^="Turn off microphone"], button[aria-label^="Turn off microphone"]',
  cameraOff:
    'div[role="button"][aria-label^="Turn off camera"], button[aria-label^="Turn off camera"]',
  inCall: 'button[aria-label="Leave call"]',
  leaveButton: 'button[aria-label="Leave call"]',
  captionsOn: 'button[aria-label^="Turn on captions"]',
  moreOptions: 'button[aria-label="More options"]',
  settingsMenuItem: "Settings",
  captionsTab: "Captions",
  meetingLanguage: "Meeting language",
  captions: {
    region: 'div[role="region"][aria-label="Captions"]',
    block: ".nMcdL",
    speaker: ".NWpY1d",
    text: ".ygicle",
  },
  // The People button's text carries the participant count ("People3"); its name comes from aria-labelledby.
  peopleButton: /^People\b/i,
  // Only checked once the Leave call button is gone, so captions or chat quoting them cannot end a recording.
  endedTexts: [
    "You left the meeting",
    "The call has ended",
    "This call has ended",
    "The call ended",
  ],
  removedTexts: [
    "You've been removed from the meeting",
    "Someone has removed you from the meeting",
  ],
  // A host refused the bot: final.
  deniedTexts: [
    "Someone in the call denied your request to join",
    "You can't join this call",
  ],
  // Nobody answered yet: ask again until the lobby timeout.
  noResponseTexts: ["No one responded to your request to join the call"],
} as const;

export type CaptionSelectors = (typeof selectors)["captions"];
