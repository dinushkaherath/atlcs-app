-- A published occurrence can be logged at most once in each staff member's calendar.
CREATE UNIQUE INDEX staff_one_entry_per_event ON staff_entries(user_id,event_id) WHERE event_id IS NOT NULL;
