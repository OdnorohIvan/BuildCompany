-- Перевірки на початкових даних. Зміни тесту відкотяться.
BEGIN;
DO $test$
DECLARE
    p integer;
    st integer;
    mat integer;
    crew integer;
    person integer;
    saved integer;
    snapshot record;
BEGIN
    SELECT * INTO STRICT snapshot FROM v_project_summary WHERE contract_no = 'БК-26-001';
    IF (snapshot.contract_value, snapshot.paid, snapshot.balance, snapshot.material_cost,
        snapshot.stage_count, snapshot.accepted_count)
        IS DISTINCT FROM (960000::numeric, 240000::numeric, 720000::numeric, 171620::numeric,
                          3::bigint, 1::bigint) THEN
        RAISE EXCEPTION 'Початковий приклад відрізняється від еталона.';
    END IF;
    SELECT customer_id INTO person FROM projects WHERE id = snapshot.id;
    SELECT id INTO STRICT crew FROM crews WHERE name = 'Моноліт';
    SELECT id INTO STRICT mat FROM materials WHERE name = 'Цемент М500';

    INSERT INTO projects (contract_no,title,address,customer_id,start_date,due_date,contract_value)
    VALUES ('QA-ROLLBACK', 'Перевірка', 'Тестова адреса', person, CURRENT_DATE, CURRENT_DATE, 1000)
    RETURNING id INTO p;
    INSERT INTO payments (project_id,receipt_no,paid_on,amount) VALUES (p,'QA-1',CURRENT_DATE,700);
    BEGIN
        INSERT INTO payments (project_id,receipt_no,paid_on,amount) VALUES (p,'QA-2',CURRENT_DATE,301);
        RAISE EXCEPTION 'Помилка перевірки ліміту оплати.';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        UPDATE projects SET contract_value = 699 WHERE id = p;
        RAISE EXCEPTION 'Помилка перевірки вартості договору.';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    INSERT INTO payments (project_id,receipt_no,paid_on,amount) VALUES (p,'QA-3',CURRENT_DATE,300);
    IF (SELECT balance FROM v_project_summary WHERE id = p) <> 0 THEN
        RAISE EXCEPTION 'Останній платіж не закрив залишок.';
    END IF;
    BEGIN
        INSERT INTO stages (project_id,position,title,crew_id,due_on)
        VALUES (p,1,'Етап для відкату',crew,CURRENT_DATE) RETURNING id INTO st;
        INSERT INTO stage_materials VALUES (st,mat,1,10), (st,mat,2,20);
        RAISE EXCEPTION 'Помилка складеного ключа.';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    IF EXISTS (SELECT 1 FROM stages WHERE project_id=p) THEN
        RAISE EXCEPTION 'Після відкату залишився етап.';
    END IF;
    INSERT INTO stages (project_id,position,title,crew_id,due_on)
    VALUES (p,1,'Етап для акта',crew,CURRENT_DATE) RETURNING id INTO saved;
    INSERT INTO stage_materials VALUES (saved,mat,1,10);
    INSERT INTO acceptance_acts VALUES (saved,'QA-ACT',CURRENT_DATE);
    BEGIN
        DELETE FROM stage_materials WHERE stage_id=saved;
        RAISE EXCEPTION 'Змінився кошторис прийнятого етапу.';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        INSERT INTO acceptance_acts VALUES (saved,'QA-SECOND',CURRENT_DATE);
        RAISE EXCEPTION 'Система дозволила повторне приймання.';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    BEGIN
        DELETE FROM projects WHERE id=p;
        RAISE EXCEPTION 'Система дозволила видалити пов’язаний договір.';
    EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN NULL;
    END;
    RAISE NOTICE 'Контрольні суми, платежі, відкат, акти та зовнішні ключі перевірено.';
END;
$test$;
ROLLBACK;
