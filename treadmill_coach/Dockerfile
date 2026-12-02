FROM node:22-alpine
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080
ENV STATIC_DIR=/app/public

COPY public /app/public
COPY server/index.mjs /app/server/index.mjs

USER node
EXPOSE 8080

CMD ["node", "/app/server/index.mjs"]
