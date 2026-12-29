/** How much one visitor can do. A day is the last 24 hours, not a calendar day. */
export const visitorLimits={
 messagesPerDay:20,
 /** Without a current viewing request: messages sent before an owner replies. */
 messagesBeforeReply:3,
 /** New conversations a day, across the site, from visitors without a current viewing request. */
 newQuestionsPerDay:25,
 /** Pending or approved viewings held at once. */
 upcomingViewings:{buyer:1,agent:3},
 /** New viewing requests a day, so canceling and requesting again has an end. */
 requestsPerDay:{buyer:3,agent:6},
} as const;
