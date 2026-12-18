FROM node:22-alpine
WORKDIR /app
COPY package.json LICENSE README.md ./
COPY src ./src
COPY bin ./bin
LABEL org.opencontainers.image.source="https://github.com/ouba-studio/ouba-card-lint"
LABEL org.opencontainers.image.description="Zero-dependency Tavern V1/V2/V3 Character Card Validator & Token Linter MCP server"
LABEL org.opencontainers.image.licenses="MIT"
LABEL io.modelcontextprotocol.server.name="io.github.ouba-studio/ouba-card-lint"
ENTRYPOINT ["node", "bin/mcp-server.mjs"]
