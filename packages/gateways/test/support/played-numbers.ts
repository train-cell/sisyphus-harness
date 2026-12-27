/** The numbers and the rules of a played WhatsApp channel, for a test and for the process that it starts. All of them are test numbers. */
export const played = {
  assistant: "15555550199",
  owner: "15555550100@s.whatsapp.net",
  second: "15555550101@s.whatsapp.net",
  rules: {
    allowed_senders: ["+1 555 555 0100", "+1 555 555 0101"],
    groups_enabled: false,
    allowed_groups: [] as string[],
    mention: "@assistant",
    max_replies_per_minute: 500,
  },
} as const;
