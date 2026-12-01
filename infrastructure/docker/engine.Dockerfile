FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
COPY tsconfig*.json ./
COPY packages ./packages
COPY apps/server ./apps/server
RUN npm ci && npm run build -w @nexusdb/server

FROM node:24-alpine AS runtime
RUN addgroup -S nexusdb && adduser -S nexusdb -G nexusdb
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=nexusdb:nexusdb /app .
USER nexusdb
EXPOSE 6380
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 CMD node -e "const net=require('net');const s=net.createConnection(6380,'127.0.0.1');s.on('connect',()=>s.end());s.on('error',()=>process.exit(1));"
CMD ["node","apps/server/dist/index.js"]
