-- Replace the three original palette assignments when they still use the standard color.
UPDATE staff_categories
SET color=CASE code WHEN 'BR' THEN '#2f9e44' WHEN 'MNR' THEN '#f08c00' ELSE '#0c8599' END,
    revision=revision+1
WHERE owner_id IS NULL AND archived_at IS NULL AND (code,color) IN
  (('BR','#0c8599'),('MNR','#2f9e44'),('GOS','#f08c00'));
--> statement-breakpoint
INSERT INTO staff_categories(id,code,name,group_name,color,min_hours,counts_serving,position,revision)
SELECT '134b2251-4dc3-4d70-930b-0a0c36c76b3a','EX','Exercise','personal','#495057',0,0,position+1,1
FROM staff_categories WHERE owner_id IS NULL AND code='PA' AND archived_at IS NULL
AND NOT EXISTS (SELECT 1 FROM staff_categories WHERE owner_id IS NULL AND code='EX');
--> statement-breakpoint
UPDATE staff_templates SET revision=revision+1
WHERE team_default=1 AND EXISTS (
  SELECT 1 FROM staff_template_blocks b JOIN staff_categories pa ON pa.id=b.category_id
  WHERE b.template_id=staff_templates.id AND b.title='Exercise' AND pa.owner_id IS NULL AND pa.code='PA'
) AND EXISTS (SELECT 1 FROM staff_categories WHERE owner_id IS NULL AND code='EX' AND archived_at IS NULL);
--> statement-breakpoint
UPDATE staff_template_blocks
SET category_id=(SELECT id FROM staff_categories WHERE owner_id IS NULL AND code='EX' AND archived_at IS NULL)
WHERE title='Exercise' AND template_id IN (SELECT id FROM staff_templates WHERE team_default=1)
AND category_id IN (SELECT id FROM staff_categories WHERE owner_id IS NULL AND code='PA')
AND EXISTS (SELECT 1 FROM staff_categories WHERE owner_id IS NULL AND code='EX' AND archived_at IS NULL);
