BEGIN;

CREATE TABLE customers (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name varchar(120) NOT NULL CHECK (btrim(name) <> ''),
    phone varchar(32) NOT NULL CHECK (btrim(phone) <> '')
);

CREATE TABLE crews (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name varchar(80) NOT NULL UNIQUE CHECK (btrim(name) <> ''),
    specialty varchar(100) NOT NULL CHECK (btrim(specialty) <> '')
);

CREATE TABLE materials (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name varchar(100) NOT NULL UNIQUE CHECK (btrim(name) <> ''),
    unit varchar(12) NOT NULL CHECK (unit IN ('шт.', 'кг', 'т', 'м', 'м²', 'м³', 'міш.'))
);

CREATE TABLE projects (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    contract_no varchar(32) NOT NULL UNIQUE CHECK (btrim(contract_no) <> ''),
    title varchar(140) NOT NULL CHECK (btrim(title) <> ''),
    address varchar(200) NOT NULL CHECK (btrim(address) <> ''),
    customer_id integer NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
    start_date date NOT NULL,
    due_date date NOT NULL,
    contract_value numeric(12,2) NOT NULL CHECK (contract_value BETWEEN 0.01 AND 9999999999.99),
    CHECK (due_date >= start_date)
);

CREATE TABLE stages (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project_id integer NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
    position integer NOT NULL CHECK (position > 0),
    title varchar(120) NOT NULL CHECK (btrim(title) <> ''),
    crew_id integer NOT NULL REFERENCES crews(id) ON DELETE RESTRICT,
    due_on date NOT NULL,
    UNIQUE (project_id, position)
);

CREATE TABLE stage_materials (
    stage_id integer NOT NULL REFERENCES stages(id) ON DELETE CASCADE,
    material_id integer NOT NULL REFERENCES materials(id) ON DELETE RESTRICT,
    quantity numeric(10,3) NOT NULL CHECK (quantity BETWEEN 0.001 AND 9999999.999),
    unit_cost numeric(12,2) NOT NULL CHECK (unit_cost BETWEEN 0.01 AND 9999999999.99),
    PRIMARY KEY (stage_id, material_id)
);

CREATE TABLE payments (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project_id integer NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
    receipt_no varchar(40) NOT NULL UNIQUE CHECK (btrim(receipt_no) <> ''),
    paid_on date NOT NULL,
    amount numeric(12,2) NOT NULL CHECK (amount BETWEEN 0.01 AND 9999999999.99)
);

CREATE TABLE acceptance_acts (
    stage_id integer PRIMARY KEY REFERENCES stages(id) ON DELETE RESTRICT,
    act_no varchar(40) NOT NULL UNIQUE CHECK (btrim(act_no) <> ''),
    signed_on date NOT NULL
);

CREATE INDEX projects_customer_idx ON projects(customer_id);
CREATE INDEX stages_crew_idx ON stages(crew_id);
CREATE INDEX stage_materials_material_idx ON stage_materials(material_id);
CREATE INDEX payments_project_date_idx ON payments(project_id, paid_on DESC);

-- All writers of the payment total serialize on the same contract row.
CREATE FUNCTION check_payment_limit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    ceiling numeric;
    received numeric;
BEGIN
    SELECT contract_value INTO STRICT ceiling
    FROM projects WHERE id = NEW.project_id FOR UPDATE;
    SELECT COALESCE(sum(amount), 0) INTO received
    FROM payments WHERE project_id = NEW.project_id;
    IF received + NEW.amount > ceiling THEN
        RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'payment_limit',
            MESSAGE = 'Сума оплат перевищує вартість договору.';
    END IF;
    RETURN NEW;
EXCEPTION WHEN no_data_found THEN
    RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'Договір не знайдено.';
END;
$$;

CREATE TRIGGER payment_limit BEFORE INSERT ON payments
FOR EACH ROW EXECUTE FUNCTION check_payment_limit();

CREATE FUNCTION check_contract_value() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.contract_value < (SELECT COALESCE(sum(amount), 0) FROM payments WHERE project_id = OLD.id) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'contract_floor',
            MESSAGE = 'Вартість договору менша за вже одержані оплати.';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER contract_floor BEFORE UPDATE OF contract_value ON projects
FOR EACH ROW EXECUTE FUNCTION check_contract_value();

-- A signed act freezes the plan for that stage. Lock the same parent when signing or editing.
CREATE FUNCTION guard_stage_plan() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    target_id integer;
BEGIN
    IF TG_TABLE_NAME = 'stages' THEN
        target_id := OLD.id;
    ELSIF TG_OP = 'DELETE' THEN
        target_id := OLD.stage_id;
    ELSE
        target_id := NEW.stage_id;
        IF TG_OP = 'UPDATE' AND OLD.stage_id <> NEW.stage_id THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Перенесення позиції між етапами заборонено.';
        END IF;
    END IF;
    PERFORM id FROM stages WHERE id = target_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM acceptance_acts WHERE stage_id = target_id) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'stage_signed',
            MESSAGE = 'Етап уже прийнято. Його кошторис закрито для змін.';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER stage_edit BEFORE UPDATE OR DELETE ON stages
FOR EACH ROW EXECUTE FUNCTION guard_stage_plan();
CREATE TRIGGER estimate_edit BEFORE INSERT OR UPDATE OR DELETE ON stage_materials
FOR EACH ROW EXECUTE FUNCTION guard_stage_plan();

CREATE FUNCTION lock_stage_for_act() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM id FROM stages WHERE id = NEW.stage_id FOR UPDATE;
    RETURN NEW;
END;
$$;
CREATE TRIGGER sign_stage BEFORE INSERT ON acceptance_acts
FOR EACH ROW EXECUTE FUNCTION lock_stage_for_act();

CREATE VIEW v_stage_summary AS
SELECT s.id, s.project_id, s.position, s.title, s.crew_id, c.name AS crew_name, s.due_on,
       a.act_no, a.signed_on, COALESCE(m.cost, 0) AS material_cost
FROM stages s
JOIN crews c ON c.id = s.crew_id
LEFT JOIN acceptance_acts a ON a.stage_id = s.id
LEFT JOIN (
    SELECT stage_id, sum(round(quantity * unit_cost, 2)) AS cost
    FROM stage_materials GROUP BY stage_id
) m ON m.stage_id = s.id;

CREATE VIEW v_project_summary AS
SELECT p.*, c.name AS customer_name, COALESCE(s.stage_count, 0) AS stage_count,
       COALESCE(s.accepted_count, 0) AS accepted_count,
       COALESCE(s.material_cost, 0) AS material_cost, COALESCE(r.paid, 0) AS paid,
       p.contract_value - COALESCE(r.paid, 0) AS balance
FROM projects p
JOIN customers c ON c.id = p.customer_id
LEFT JOIN (
    SELECT project_id, count(*) AS stage_count, count(act_no) AS accepted_count,
           sum(material_cost) AS material_cost
    FROM v_stage_summary GROUP BY project_id
) s ON s.project_id = p.id
LEFT JOIN (
    SELECT project_id, sum(amount) AS paid FROM payments GROUP BY project_id
) r ON r.project_id = p.id;

CREATE VIEW v_material_needs AS
SELECT s.project_id, m.id AS material_id, m.name, m.unit,
       sum(sm.quantity) AS quantity, sum(round(sm.quantity * sm.unit_cost, 2)) AS cost
FROM stage_materials sm
JOIN stages s ON s.id = sm.stage_id
JOIN materials m ON m.id = sm.material_id
GROUP BY s.project_id, m.id, m.name, m.unit;

-- This group is also used by a separately restored database.
CREATE ROLE build_access NOLOGIN;
GRANT USAGE ON SCHEMA public TO build_access;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO build_access;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO build_access;
GRANT INSERT, UPDATE, DELETE ON customers, crews, projects, stages TO build_access;
GRANT INSERT, DELETE ON materials TO build_access;
GRANT UPDATE (name) ON materials TO build_access;
GRANT INSERT, DELETE ON stage_materials TO build_access;
GRANT INSERT ON payments, acceptance_acts TO build_access;
COMMIT;
