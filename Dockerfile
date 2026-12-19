# Node 22.18+ runs the TypeScript sources directly, so there is no build step.
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
# The card data is downloaded from Scryfall into /app/data when the server first starts.
# Audit and chat logs are written to /app/logs; mount a volume there to keep them.
RUN mkdir data logs && chown node:node data logs
USER node
ENV HOST=0.0.0.0 PORT=3000
EXPOSE 3000
CMD ["node", "src/server.ts"]
