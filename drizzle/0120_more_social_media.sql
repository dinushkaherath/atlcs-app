-- Append ACS social links without changing existing resource order or visibility.
UPDATE more_resources
SET links = json_insert(links, '$[#]', json_object(
  'title', 'ACS on YouTube',
  'href', 'https://www.youtube.com/@atlantachristianstudents',
  'description', '@atlantachristianstudents'
)), revision = '7a988fef-eb0b-4629-afb0-1467602d3677'
WHERE id=1 AND NOT EXISTS (
  SELECT 1 FROM json_each(more_resources.links)
  WHERE rtrim(lower(json_extract(value, '$.href')), '/') IN (
    'https://www.youtube.com/@atlantachristianstudents', 'https://youtube.com/@atlantachristianstudents'
  )
);

UPDATE more_resources
SET links = json_insert(links, '$[#]', json_object(
  'title', 'ACS Georgia Tech on Instagram',
  'href', 'https://www.instagram.com/acs_gt/',
  'description', '@acs_gt'
)), revision = '881e50bc-bf40-4c56-858b-efea8484a3da'
WHERE id=1 AND NOT EXISTS (
  SELECT 1 FROM json_each(more_resources.links)
  WHERE rtrim(lower(json_extract(value, '$.href')), '/') IN (
    'https://www.instagram.com/acs_gt', 'https://instagram.com/acs_gt'
  )
);

UPDATE more_resources
SET links = json_insert(links, '$[#]', json_object(
  'title', 'ACS Georgia State on Instagram',
  'href', 'https://www.instagram.com/acs_gsu/',
  'description', '@acs_gsu'
)), revision = 'e67ba441-4a79-4159-8f0f-eb5204013691'
WHERE id=1 AND NOT EXISTS (
  SELECT 1 FROM json_each(more_resources.links)
  WHERE rtrim(lower(json_extract(value, '$.href')), '/') IN (
    'https://www.instagram.com/acs_gsu', 'https://instagram.com/acs_gsu'
  )
);
