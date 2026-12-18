-- Restore the managed Free ebooks entry without changing other resources.
-- If it is hidden, retain its saved position and custom fields. If it was
-- removed, append the original resource. Leave an already visible link alone.
UPDATE more_resources
SET links = CASE
  WHEN EXISTS (
    SELECT 1 FROM json_each(more_resources.links)
    WHERE json_extract(value, '$.href') = '#ebooks'
  ) THEN json_remove(links, (
    SELECT '$[' || key || '].visible' FROM json_each(more_resources.links)
    WHERE json_extract(value, '$.href') = '#ebooks'
    ORDER BY key LIMIT 1
  ))
  ELSE json_insert(links, '$[#]', json_object(
    'title', 'Free ebooks', 'href', '#ebooks', 'description', ''
  ))
END, revision = '1e0c878d-394b-4987-8c1e-2b7df74bf708'
WHERE id=1 AND NOT EXISTS (
  SELECT 1 FROM json_each(more_resources.links)
  WHERE json_extract(value, '$.href') = '#ebooks'
    AND json_type(value, '$.visible') IS NOT 'false'
);
