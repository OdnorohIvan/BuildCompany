-- 1. Кількість записів у восьми таблицях
SELECT 'customers' AS relation, count(*) AS rows FROM customers
UNION ALL SELECT 'crews', count(*) FROM crews
UNION ALL SELECT 'projects', count(*) FROM projects
UNION ALL SELECT 'stages', count(*) FROM stages
UNION ALL SELECT 'materials', count(*) FROM materials
UNION ALL SELECT 'stage_materials', count(*) FROM stage_materials
UNION ALL SELECT 'payments', count(*) FROM payments
UNION ALL SELECT 'acceptance_acts', count(*) FROM acceptance_acts;

-- 2. Об’єкти, замовники та стан розрахунків
SELECT contract_no, title, customer_name, contract_value, paid, balance
FROM v_project_summary ORDER BY contract_no;

-- 3. Потреба в матеріалах дуплексу
SELECT m.name, m.unit, m.quantity, m.cost
FROM v_material_needs m JOIN projects p ON p.id = m.project_id
WHERE p.contract_no = 'БК-26-001' ORDER BY m.name;

-- 4. Етапи з бригадами й актами для одного договору
SELECT s.position, s.title, s.crew_name, s.material_cost, s.act_no
FROM v_stage_summary s JOIN projects p ON p.id = s.project_id
WHERE p.contract_no = 'БК-26-001' ORDER BY s.position;

-- 5. Незакриті етапи з терміном до контрольної дати включно
SELECT p.contract_no, s.title, s.due_on, s.crew_name
FROM v_stage_summary s JOIN projects p ON p.id = s.project_id
WHERE s.act_no IS NULL AND s.due_on <= DATE '2026-12-15'
ORDER BY s.due_on, s.id;

-- 6. Місячні надходження на всіх об’єктах
SELECT to_char(paid_on, 'YYYY-MM') AS month, count(*) AS receipts, sum(amount) AS total
FROM payments GROUP BY 1 ORDER BY 1;

-- 7. Договори без жодної оплати
SELECT p.contract_no, p.title FROM projects p
WHERE NOT EXISTS (SELECT 1 FROM payments r WHERE r.project_id = p.id)
ORDER BY p.contract_no;

-- 8. Навантаження бригад за кількістю відкритих етапів
SELECT c.name, count(s.id) FILTER (WHERE s.act_no IS NULL) AS open_stages
FROM crews c LEFT JOIN v_stage_summary s ON s.crew_id = c.id
GROUP BY c.id, c.name ORDER BY open_stages DESC, c.name;
