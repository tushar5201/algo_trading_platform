FROM python:3.11-slim
WORKDIR /app
COPY pyproject.toml ./
COPY src ./src
# The import check makes a wrong src/ layout fail HERE with a clear error, instead of a crash loop later.
RUN pip install --no-cache-dir . \
 && python -c "import mcp_trading; print('mcp_trading', mcp_trading.__version__, 'installed at', mcp_trading.__file__)"
RUN useradd -m app
USER app
ENV HOST=0.0.0.0 PORT=8002
EXPOSE 8002
CMD ["python", "-m", "mcp_trading"]
