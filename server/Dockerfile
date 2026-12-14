# 基础镜像可覆盖，便于使用国内镜像源（例：docker.m.daocloud.io/library/python:3.12-slim）
ARG PYTHON_IMAGE=python:3.12-slim
FROM ${PYTHON_IMAGE}

# pip 源可覆盖（例：https://pypi.tuna.tsinghua.edu.cn/simple），留空则用默认源
ARG PIP_INDEX_URL=""

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    NOTEBOX_DATA_DIR=/app/data \
    NOTEBOX_PORT=8787

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir --upgrade pip \
    && if [ -n "$PIP_INDEX_URL" ]; then \
         pip install --no-cache-dir -i "$PIP_INDEX_URL" -r requirements.txt; \
       else \
         pip install --no-cache-dir -r requirements.txt; \
       fi

COPY app ./app

RUN mkdir -p /app/data \
    && useradd -r -u 10001 notebox \
    && chown -R notebox:notebox /app
USER notebox

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=12s --retries=3 \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8787/api/health', timeout=5).status == 200 else 1)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8787", "--proxy-headers", "--forwarded-allow-ips", "*"]
