-- Add feedback submission as an administrator-managed More resource.
-- Do not move, duplicate, or reveal any existing resource.
UPDATE more_resources
SET links = json_insert(links, '$[#]', json_object(
  'title', 'Send feedback',
  'href', '#feedback',
  'description', 'Report a bug or suggest an improvement'
)), revision = '81b77c1b-7ad9-4495-8e36-cdcd9960894f'
WHERE id=1 AND NOT EXISTS (
  SELECT 1 FROM json_each(more_resources.links)
  WHERE json_extract(value, '$.href') = '#feedback'
);
