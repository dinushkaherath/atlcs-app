import {defaultQuietHours} from '../public/quiet-hours.js';

export const quietHoursColumns=`q.start_min,q.end_min,q.zone,r.revival_mode,r.revival_start_min,r.revival_end_min,r.revival_lock_min,
  (SELECT rc.revival_content FROM morning_revival_content rc WHERE rc.user_id=r.user_id) AS revival_content`;
export const quietHoursFor=async (db,user)=>{
  const row=await db.prepare(`SELECT ${quietHoursColumns} FROM quiet_hours q
    LEFT JOIN morning_revival r USING(user_id) WHERE q.user_id=?`).bind(user).first();
  return row?{...row,revival_mode:row.revival_mode??defaultQuietHours.revival_mode,
    revival_lock_min:row.revival_lock_min??defaultQuietHours.revival_lock_min,
    revival_content:row.revival_content??defaultQuietHours.revival_content}:defaultQuietHours;
};
