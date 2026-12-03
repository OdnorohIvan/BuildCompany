FROM python:3.13-slim
WORKDIR /app
COPY api/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY api/ ./api/
COPY frontend/ ./frontend/
USER 65534:65534
EXPOSE 8000
CMD ["gunicorn", "--chdir", "api", "--bind", "0.0.0.0:8000", "--workers", "2", "--threads", "2", "app:app"]
