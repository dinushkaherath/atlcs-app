-- Move the previously fixed More link into the administrator-managed list.
UPDATE more_resources
SET links = json('[{"title":"Find Small Groups","href":"#groups","description":""}' ||
  CASE WHEN json_array_length(links)=0 THEN ']' ELSE ',' || substr(json(links),2) END),
  revision = '37934616-7e00-4c71-a707-43232cd96383'
WHERE id=1;
