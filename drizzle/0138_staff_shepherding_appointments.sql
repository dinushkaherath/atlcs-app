UPDATE staff_categories
SET is_appointment = 1, revision = revision + 1
WHERE owner_id IS NULL AND archived_at IS NULL AND is_appointment = 0
  AND (code = 'SHP' OR lower(trim(name)) = 'shepherding');
