export const emailOptions={
  approval:['Community access approval',true],rsvps:['Event RSVPs and schedule changes',true],
  invitations:['Small group invitations and approvals',true],requests:['Group join requests for leaders',false],
  resolution:['Feedback resolution',true],overdue:['Weekly overdue timesheet reminder',false],
  reading:['Reading schedule reminders',false]
};
export const teamNotificationCategories=['team_handoffs','team_coverage','team_student_contacts','team_schedule','team_timesheets'];
export const notificationCategories={
  team_timesheets:['Timesheet deadline reminders',true,true],
  team_schedule:['Shared timesheet activities',true,true],
  team_handoffs:['Appointment handoffs',true,true],
  team_coverage:['Appointment coverage and pickups',true,true],
  team_student_contacts:['Student contact assignments and requests',true,true],
  library:['Library files shared with you, comments and mentions',true,true],
  albums:['Shared albums: added to an album and new photos',true,true],
  direct:['Direct messages',false,'messages'],
  group:['Group messages',true,'messages'],
  mentions:['Mentions and tags',true,'messages'],
  replies:['Message replies',true,'messages'],
  reactions:['Message reactions',false,false],
  reels:['Glimmers',true,'reels'],
  announcements:['Announcements',true,'announcements'],
  events:['Events and reminders',true,'events'],
  media:['New recordings',true,'media'],
  youtube_live:['YouTube livestreams',false,false],
  reading:['Reading schedule reminders',false,false],
  revival:['Morning Revival reminders',false,false]
};
