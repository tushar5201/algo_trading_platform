FROM python:3.11-slim
WORKDIR /app
COPY pyproject.toml ./
COPY src ./src
RUN pip install --no-cache-dir .
RUN useradd -m app
USER app
ENV HOST=0.0.0.0 PORT=8002
EXPOSE 8002
CMD ["python", "-m", "mcp_trading"]
