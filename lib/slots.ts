import type { Tx } from './db';

export const TODAY = `(now() AT TIME ZONE 'Asia/Dhaka')::date`;
export const SLOT_DAY = `(s.start_at AT TIME ZONE 'Asia/Dhaka')::date`;

/** Expands the weekly template into bookable rows. Safe to call repeatedly. */
export function ensureSlots(t: Tx, date: string) {
  return t.q(
    `INSERT INTO slots (doctor_id, branch_id, start_at)
     SELECT ds.doctor_id, ds.branch_id, g AT TIME ZONE 'Asia/Dhaka'
       FROM doctor_schedules ds,
            generate_series($1::date + ds.start_time, $1::date + ds.end_time - ds.slot_minutes * interval '1 minute', ds.slot_minutes * interval '1 minute') g
      WHERE ds.weekday = extract(dow FROM $1::date)
        AND NOT EXISTS (SELECT 1 FROM schedule_exceptions x WHERE x.doctor_id = ds.doctor_id AND x.on_date = $1::date)
     ON CONFLICT (doctor_id, start_at) DO NOTHING`,
    [date],
  );
}
