# 基础镜像可覆盖，便于使用国内镜像源（例：docker.m.daocloud.io/library/python:3.12-slim）
ARG PYTHON_IMAGE=python:3.12-slim
FROM ${PYTHON_IMAGE}

# pip 源可覆盖（例：https://pypi.tuna.tsinghua.edu.cn/simple），留空则自动挑选
ARG PIP_INDEX_URL=""
# 下载超时与重试：国内网络慢时更容易撑过去
ARG PIP_DEFAULT_TIMEOUT=60
ARG PIP_RETRIES=5

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    NOTEBOX_DATA_DIR=/app/data \
    NOTEBOX_PORT=8787 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_DEFAULT_TIMEOUT=${PIP_DEFAULT_TIMEOUT} \
    PIP_RETRIES=${PIP_RETRIES}

WORKDIR /app

COPY requirements.txt ./

# 说明：
#   1. 不再升级 pip —— 基础镜像自带的 pip 足够，升级会多下载 2MB 且常成为失败点
#   2. 依次尝试「指定源 → 清华镜像 → 官方源」，任意一个成功即可，避免国内网络直接卡死
RUN set -eux; \
    if [ -n "$PIP_INDEX_URL" ]; then \
      pip install --no-cache-dir -i "$PIP_INDEX_URL" -r requirements.txt \
      || pip install --no-cache-dir -i https://pypi.tuna.tsinghua.edu.cn/simple -r requirements.txt \
      || pip install --no-cache-dir -r requirements.txt; \
    else \
      pip install --no-cache-dir -r requirements.txt \
      || pip install --no-cache-dir -i https://pypi.tuna.tsinghua.edu.cn/simple -r requirements.txt \
      || pip install --no-cache-dir -i https://mirrors.aliyun.com/pypi/simple/ -r requirements.txt; \
    fi

COPY app ./app

RUN mkdir -p /app/data \
    && useradd -r -u 10001 notebox \
    && chown -R notebox:notebox /app

# 启动脚本：以 root 启动修正数据目录属主，再降权到 notebox 运行
# （解决宿主机 bind mount 目录属主为 root 时数据库无法写入的问题）
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh
USER root
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=12s --retries=3 \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8787/api/health', timeout=5).status == 200 else 1)"

# 注意：这里刻意不加 --forwarded-allow-ips *
# 那会让任何人伪造 X-Forwarded-For，限流与审计都会被绕过。
# 反向代理的可信来源由应用侧的 NOTEBOX_TRUSTED_PROXIES 控制（默认只信本机）。
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8787"]
