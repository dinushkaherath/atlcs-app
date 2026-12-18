INSERT INTO staff_categories(id,code,name,group_name,color,min_hours,counts_serving,is_appointment,position,revision)
 SELECT 'ceaee8ee-b456-4686-8f62-ff068c4ec339','APT','Appointment','serving',color,0,1,1,position+1,1
 FROM staff_categories WHERE owner_id IS NULL AND archived_at IS NULL AND (code='SHP' OR lower(trim(name))='shepherding')
 ORDER BY (code='SHP') DESC LIMIT 1;

CREATE TABLE staff_0147_entries AS
 SELECT e.id FROM staff_entries e JOIN staff_categories c ON c.id=e.category_id
 WHERE c.owner_id IS NULL AND (c.code='SHP' OR lower(trim(c.name))='shepherding')
 AND EXISTS(SELECT 1 FROM staff_categories WHERE id='ceaee8ee-b456-4686-8f62-ff068c4ec339')
 AND EXISTS(SELECT 1 FROM staff_entry_students es WHERE es.entry_id=e.id);
CREATE TABLE staff_0147_handoffs AS SELECT * FROM staff_appointment_handoffs WHERE entry_id IN (SELECT id FROM staff_0147_entries);
UPDATE staff_weeks SET revision=revision+1 WHERE (user_id,term_id,week) IN
 (SELECT user_id,term_id,week FROM staff_entries WHERE id IN (SELECT id FROM staff_0147_entries));
UPDATE staff_entries SET category_id='ceaee8ee-b456-4686-8f62-ff068c4ec339',revision=revision+1
 WHERE id IN (SELECT id FROM staff_0147_entries);
DELETE FROM staff_appointment_handoffs WHERE entry_id NOT IN (SELECT id FROM staff_entries WHERE category_id='ceaee8ee-b456-4686-8f62-ff068c4ec339');
INSERT INTO staff_appointment_handoffs(id,entry_id,sender,recipient,entry_revision)
 SELECT h.id,h.entry_id,h.sender,h.recipient,e.revision FROM staff_0147_handoffs h JOIN staff_entries e ON e.id=h.entry_id;
DROP TABLE staff_0147_handoffs;
DROP TABLE staff_0147_entries;
