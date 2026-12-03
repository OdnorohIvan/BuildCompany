"""REST API навчальної інформаційної системи будівельної компанії."""
import re
from datetime import date
from decimal import Decimal, InvalidOperation
from pathlib import Path

import psycopg
from flask import Flask, jsonify, request
from flask.json.provider import DefaultJSONProvider
from psycopg import sql
from psycopg.rows import dict_row
from werkzeug.exceptions import HTTPException, BadRequest, NotFound, Conflict


class ApiJSON(DefaultJSONProvider):
    @staticmethod
    def default(value):
        if isinstance(value, date):
            return value.isoformat()
        return DefaultJSONProvider.default(value)


frontend = Path(__file__).resolve().parents[1] / "frontend"
app = Flask(__name__, static_folder=str(frontend), static_url_path="/assets")
app.json = ApiJSON(app)
app.json.ensure_ascii = False
app.config["MAX_CONTENT_LENGTH"] = 128 * 1024
CATALOGS = {"customers": ("name", "phone"), "crews": ("name", "specialty"), "materials": ("name", "unit")}
UNITS = {"шт.", "кг", "т", "м", "м²", "м³", "міш."}
LIMITS = {"name": 120, "phone": 32, "specialty": 100, "unit": 12, "title": 140,
          "address": 200, "contract_no": 32, "receipt_no": 40, "act_no": 40}


def db():
    return psycopg.connect(row_factory=dict_row, connect_timeout=5)


def payload():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise BadRequest("Очікується об’єкт JSON.")
    return data


def string(data, key, limit=None):
    value = data.get(key)
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > (limit or LIMITS[key]):
        raise BadRequest(f"Перевірте текстове поле {key}.")
    return value.strip()


def positive_id(data, key):
    value = data.get(key)
    if isinstance(value, bool) or not re.fullmatch(r"[1-9][0-9]{0,9}", str(value)) or int(value) > 2147483647:
        raise BadRequest(f"Поле {key} має містити додатне ціле число.")
    return int(value)


def number(data, key, places=2, digits=12):
    try:
        value = Decimal(str(data.get(key)))
        if not value.is_finite() or value <= 0 or value >= 10 ** (digits - places):
            raise ValueError()
        if value != value.quantize(Decimal(1).scaleb(-places)):
            raise ValueError()
        return value
    except (InvalidOperation, ValueError):
        raise BadRequest(f"Некоректне значення {key}. Дозволено до {places} знаків після коми.")


def day(data, key):
    value = data.get(key)
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise BadRequest(f"Перевірте дату {key}.")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise BadRequest(f"Перевірте дату {key}.")


def existing(cursor):
    row = cursor.fetchone()
    if row is None:
        raise NotFound("Запис не знайдено.")
    return row


@app.errorhandler(HTTPException)
def http_error(error):
    return jsonify(error=error.description), error.code


@app.errorhandler(psycopg.Error)
def database_error(error):
    constraint = error.diag.constraint_name
    if constraint in {"payment_limit", "contract_floor", "stage_signed"}:
        return jsonify(error=error.diag.message_primary), 409
    if error.sqlstate in {"23001", "23503"}:
        message = ("Запис використовується в інших таблицях." if request.method == "DELETE"
                   else "Пов’язаний запис не існує або вже видалений.")
        return jsonify(error=message), 409
    if error.sqlstate == "23505":
        return jsonify(error="Такий номер, назва або позиція вже існує."), 409
    if error.sqlstate in {"23514", "23502", "22001", "22003", "22008", "22P02"}:
        return jsonify(error="Значення порушує обмеження бази даних."), 400
    if isinstance(error, psycopg.OperationalError):
        return jsonify(error="База даних тимчасово недоступна."), 503
    app.logger.exception("Помилка PostgreSQL")
    return jsonify(error="Помилка під час виконання запиту."), 500


@app.get("/")
def index():
    return app.send_static_file("index.html")


@app.get("/api/health")
def health():
    with db() as conn:
        conn.execute("SELECT 1 FROM v_project_summary LIMIT 1")
    return jsonify(status="ok")


@app.get("/api/catalogs")
def catalogs():
    with db() as conn:
        return jsonify({table: conn.execute(
            sql.SQL("SELECT * FROM {} ORDER BY name, id").format(sql.Identifier(table))
        ).fetchall() for table in CATALOGS})


@app.route("/api/catalogs/<kind>", methods=["POST"])
@app.route("/api/catalogs/<kind>/<int:item_id>", methods=["PUT", "DELETE"])
def change_catalog(kind, item_id=None):
    if kind not in CATALOGS:
        raise NotFound("Довідник не знайдено.")
    table = sql.Identifier(kind)
    with db() as conn:
        if request.method == "DELETE":
            existing(conn.execute(sql.SQL("DELETE FROM {} WHERE id=%s RETURNING id").format(table), (item_id,)))
            return "", 204
        data = payload()
        first, second = CATALOGS[kind]
        max_name = {"customers": 120, "crews": 80, "materials": 100}[kind]
        values = (string(data, first, max_name), string(data, second))
        if kind == "materials" and values[1] not in UNITS:
            raise BadRequest("Оберіть одиницю виміру зі списку.")
        col = sql.Identifier(second)
        if request.method == "POST":
            stmt = sql.SQL("INSERT INTO {} (name,{}) VALUES (%s,%s) RETURNING *").format(table, col)
            return jsonify(conn.execute(stmt, values).fetchone()), 201
        if kind == "materials":
            old = existing(conn.execute("SELECT unit FROM materials WHERE id=%s", (item_id,)))
            if values[1] != old["unit"]:
                raise Conflict("Одиниця виміру закріплена за матеріалом.")
            return jsonify(existing(conn.execute("UPDATE materials SET name=%s WHERE id=%s RETURNING *",
                                                 (values[0], item_id))))
        stmt = sql.SQL("UPDATE {} SET name=%s, {}=%s WHERE id=%s RETURNING *").format(table, col)
        return jsonify(existing(conn.execute(stmt, (*values, item_id))))


@app.get("/api/projects")
def project_list():
    term = request.args.get("q", "").strip()[:160]
    with db() as conn:
        rows = conn.execute("""
            SELECT * FROM v_project_summary
            WHERE strpos(lower(concat_ws(' ', contract_no, title, address, customer_name)), lower(%s)) > 0
            ORDER BY contract_no
        """, (term,)).fetchall()
        return jsonify(rows)


@app.get("/api/projects/<int:project_id>")
def project_detail(project_id):
    with db() as conn:
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        project = existing(conn.execute("SELECT * FROM v_project_summary WHERE id=%s", (project_id,)))
        stages = conn.execute("SELECT * FROM v_stage_summary WHERE project_id=%s ORDER BY position",
                              (project_id,)).fetchall()
        lines = conn.execute("""
            SELECT sm.*, m.name, m.unit, round(sm.quantity * sm.unit_cost, 2) AS line_cost
            FROM stage_materials sm JOIN stages s ON s.id=sm.stage_id JOIN materials m ON m.id=sm.material_id
            WHERE s.project_id=%s ORDER BY s.position, m.name
        """, (project_id,)).fetchall()
        by_stage = {s["id"]: s for s in stages}
        for stage in stages:
            stage["lines"] = []
        for line in lines:
            by_stage[line["stage_id"]]["lines"].append(line)
        payments = conn.execute("SELECT * FROM payments WHERE project_id=%s ORDER BY paid_on DESC, id DESC",
                                (project_id,)).fetchall()
        needs = conn.execute("SELECT * FROM v_material_needs WHERE project_id=%s ORDER BY name",
                             (project_id,)).fetchall()
        return jsonify(project=project, stages=stages, payments=payments, materials=needs)


@app.post("/api/projects")
@app.route("/api/projects/<int:project_id>", methods=["PUT", "DELETE"])
def change_project(project_id=None):
    with db() as conn:
        if request.method == "DELETE":
            existing(conn.execute("DELETE FROM projects WHERE id=%s RETURNING id", (project_id,)))
            return "", 204
        d = payload()
        starts, ends = day(d, "start_date"), day(d, "due_date")
        if ends < starts:
            raise BadRequest("Строк договору має завершуватися після початку або того самого дня.")
        values = (string(d, "contract_no"), string(d, "title"), string(d, "address"),
                  positive_id(d, "customer_id"), starts, ends, number(d, "contract_value"))
        if request.method == "POST":
            row = conn.execute("""
                INSERT INTO projects (contract_no,title,address,customer_id,start_date,due_date,contract_value)
                VALUES (%s,%s,%s,%s,%s,%s,%s) RETURNING *
            """, values).fetchone()
            return jsonify(row), 201
        row = existing(conn.execute("""
            UPDATE projects SET contract_no=%s,title=%s,address=%s,customer_id=%s,start_date=%s,
                                due_date=%s,contract_value=%s WHERE id=%s RETURNING *
        """, (*values, project_id)))
        return jsonify(row)


@app.post("/api/projects/<int:project_id>/stages")
@app.route("/api/stages/<int:stage_id>", methods=["PUT", "DELETE"])
def change_stage(project_id=None, stage_id=None):
    with db() as conn:
        if request.method == "DELETE":
            existing(conn.execute("DELETE FROM stages WHERE id=%s RETURNING id", (stage_id,)))
            return "", 204
        d = payload()
        values = (positive_id(d, "position"), string(d, "title", 120), positive_id(d, "crew_id"), day(d, "due_on"))
        lines = d.get("lines")
        if not isinstance(lines, list) or len(lines) > 100 or any(not isinstance(x, dict) for x in lines):
            raise BadRequest("Передайте до 100 позицій кошторису.")
        if request.method == "POST":
            stage = conn.execute("""
                INSERT INTO stages (position,title,crew_id,due_on,project_id)
                VALUES (%s,%s,%s,%s,%s) RETURNING id
            """, (*values, project_id)).fetchone()
        else:
            stage = existing(conn.execute("""
                UPDATE stages SET position=%s,title=%s,crew_id=%s,due_on=%s WHERE id=%s RETURNING id
            """, (*values, stage_id)))
            conn.execute("DELETE FROM stage_materials WHERE stage_id=%s", (stage_id,))
        for line in lines:
            conn.execute("""
                INSERT INTO stage_materials (stage_id,material_id,quantity,unit_cost) VALUES (%s,%s,%s,%s)
            """, (stage["id"], positive_id(line, "material_id"), number(line, "quantity", 3, 10), number(line, "unit_cost")))
        return jsonify(stage), 201 if request.method == "POST" else 200


@app.post("/api/stages/<int:stage_id>/acts")
def sign_act(stage_id):
    d = payload()
    with db() as conn:
        row = conn.execute("""
            INSERT INTO acceptance_acts (stage_id,act_no,signed_on) VALUES (%s,%s,%s) RETURNING *
        """, (stage_id, string(d, "act_no"), day(d, "signed_on"))).fetchone()
        return jsonify(row), 201


@app.post("/api/projects/<int:project_id>/payments")
def add_payment(project_id):
    d = payload()
    with db() as conn:
        row = conn.execute("""
            INSERT INTO payments (project_id,receipt_no,paid_on,amount) VALUES (%s,%s,%s,%s) RETURNING *
        """, (project_id, string(d, "receipt_no"), day(d, "paid_on"), number(d, "amount"))).fetchone()
        return jsonify(row), 201
