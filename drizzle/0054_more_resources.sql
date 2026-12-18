CREATE TABLE more_resources (
  id INTEGER PRIMARY KEY CHECK (id=1),
  revision TEXT NOT NULL,
  links TEXT NOT NULL CHECK (json_valid(links) AND json_type(links)='array')
);

INSERT INTO more_resources VALUES (1,'initial',json_array(
  json_object('title','Messages','href','#messages','description',''),
  json_object('title','Events','href','#events','description',''),
  json_object('title','Announcements','href','#announcements','description',''),
  json_object('title','Glimmers','href','#reels','description',''),
  json_object('title','Free ebooks','href','#ebooks','description','')
));
