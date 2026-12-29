import type { Tx } from './db';
import { hashPassword } from './password';
import { ensureSlots, TODAY } from './slots';

export const DEMO_PASSWORD = 'demo1234';

/** Fictional sample data only. */
export async function seed(t: Tx) {
  await t.exec(`
    INSERT INTO branches (code, name) VALUES ('DH','Dhanmondi'),('UT','Uttara'),('MR','Mirpur');
    INSERT INTO tests (code, name, price, tat_hours) VALUES
      ('CBC','Complete blood count',500,6),('LIP','Lipid profile',1200,8),('HBA','HbA1c',1100,8),('ECG','ECG',600,2);`);
  const hash = hashPassword(DEMO_PASSWORD);
  const users: [string, string, string, number | null][] = [
    ['patient', 'Arif Hasan', 'patient', null],
    ['reception', 'Rina Akter', 'receptionist', 1],
    ['doctor', 'Dr. Farhana Rahman', 'doctor', null],
    ['lab', 'Liton Das', 'lab_tech', 1],
    ['pathologist', 'Dr. Selina Karim', 'pathologist', 1],
    ['cashier', 'Jamal Hossain', 'cashier', 1],
    ['manager', 'Mahbub Chowdhury', 'manager', null],
    ['uttara', 'Tania Rahman', 'receptionist', 2],
  ];
  for (const [name, full, role, branch] of users)
    await t.q('INSERT INTO users (email, password_hash, full_name, role, branch_id) VALUES ($1,$2,$3,$4,$5)', [
      `${name}@medibranch.test`, hash, full, role, branch,
    ]);
  await t.exec(`
    INSERT INTO doctors (user_id, full_name, specialty, fee, avg_minutes) VALUES
      (3,'Dr. Farhana Rahman','Cardiology',800,12),(NULL,'Dr. Kamal Hossain','Medicine',600,10),(NULL,'Dr. Nusrat Jahan','Gynaecology',700,15);
    INSERT INTO doctor_schedules (doctor_id, branch_id, weekday, start_time, end_time, slot_minutes)
      SELECT 1, 1, d, '09:00'::time, '23:00'::time, 20 FROM generate_series(0,6) d
      UNION ALL SELECT 2, CASE WHEN d % 2 = 0 THEN 1 ELSE 2 END, d, '09:00', '23:00', 20 FROM generate_series(0,6) d
      UNION ALL SELECT 3, CASE WHEN d % 2 = 0 THEN 2 ELSE 3 END, d, '10:00', '22:00', 20 FROM generate_series(0,6) d;`);
  const names = ['Arif Hasan', 'Sadia Islam', 'Rafiq Uddin', 'Nadia Sultana', 'Tanvir Ahmed', 'Mitu Akter'];
  for (const [i, n] of names.entries())
    await t.q('INSERT INTO patients (mrn, full_name, phone, user_id) VALUES ($1,$2,$3,$4)', [
      `MB-${100001 + i}`, n, `0170000000${i + 1}`, i === 0 ? 1 : null,
    ]);
  const [{ d }] = await t.q(`SELECT ${TODAY}::text AS d`);
  await ensureSlots(t, d);
  // A small queue for the first doctor so the live screens have something to show.
  for (const [i, patient] of [2, 3, 4, 5].entries()) {
    const [s] = await t.q(`UPDATE slots SET status='booked' WHERE id=(SELECT id FROM slots WHERE doctor_id=1 ORDER BY start_at OFFSET $1 LIMIT 1) RETURNING id`, [i]);
    const [a] = await t.q(`INSERT INTO appointments (slot_id, patient_id, status, idempotency_key) VALUES ($1,$2,'checked_in',$3) RETURNING id`, [s.id, patient, `seed-${i}`]);
    await t.q(`INSERT INTO queue_tokens (appointment_id, doctor_id, branch_id, queue_date, token_no, status) VALUES ($1,1,1,$2::date,$3,$4)`, [a.id, d, i + 1, i === 0 ? 'serving' : 'waiting']);
    await t.q(`INSERT INTO invoices (patient_id, branch_id, appointment_id, description, total) VALUES ($1,1,$2,'Consultation: Dr. Farhana Rahman',800)`, [patient, a.id]);
  }
  await t.exec(`
    INSERT INTO invoices (patient_id, branch_id, description, total) VALUES (1,1,'Lab: Lipid profile',1200),(2,1,'Lab: HbA1c',1100),(3,1,'Lab: Complete blood count',500);
    INSERT INTO lab_orders (patient_id, branch_id, test_id, invoice_id, barcode, status, result, entered_by, approved_by, published_at, due_at) VALUES
      (1,1,2,5,'DH-LIP-1001','published','Total cholesterol 182 mg/dL; LDL 104; HDL 48; Triglycerides 150',4,5,now(),now()),
      (2,1,3,6,'DH-HBA-1002','pending_approval','HbA1c 5.6%',4,NULL,NULL,now() + interval '5 hours'),
      (3,1,1,7,'DH-CBC-1003','collected',NULL,NULL,NULL,NULL,now() - interval '1 hour');`);
}
