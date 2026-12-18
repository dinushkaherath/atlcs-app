-- Move the fixed Gallery link into the managed More resource list.
-- Keep any existing Gallery link, including a hidden or renamed one.
UPDATE more_resources
SET links = json_insert(links, '$[#]', json_object(
  'title', 'Gallery',
  'href', '#gallery',
  'description', 'Photos and videos from ACS'
)), revision = 'eed8152d-964f-4c02-95e6-982f2fa81fb4'
WHERE id=1 AND NOT EXISTS (
  SELECT 1 FROM json_each(more_resources.links)
  WHERE json_extract(value, '$.href') = '#gallery'
);
