FROM node:22-alpine AS deps
WORKDIR /app
COPY package*.json ./
# npm only links a workspace into node_modules if its package.json is here.
COPY packages/land-grab-core/package.json ./packages/land-grab-core/
COPY packages/land-grab-protocol/package.json ./packages/land-grab-protocol/
# Build only: the player page is one HTML file, so the image below doesn't need its packages.
COPY apps/land-grab-web/package.json ./apps/land-grab-web/
RUN npm ci --ignore-scripts

FROM deps AS builder
COPY . .
# Vite embeds VITE_* at build time — pass when building for production Cognito
ARG VITE_COGNITO_DOMAIN=
ARG VITE_COGNITO_CLIENT_ID=
ARG VITE_COGNITO_SCOPES=
ARG VITE_DISABLE_AUTH=
ENV VITE_COGNITO_DOMAIN=$VITE_COGNITO_DOMAIN \
    VITE_COGNITO_CLIENT_ID=$VITE_COGNITO_CLIENT_ID \
    VITE_COGNITO_SCOPES=$VITE_COGNITO_SCOPES \
    VITE_DISABLE_AUTH=$VITE_DISABLE_AUTH
RUN npm run build:client
RUN npm run build:server
# Served at LAND_GRAB_HOST by the same server it plays on.
RUN VITE_LAND_GRAB_SERVER_URL=same-origin npm run build:land-grab-web

# Separate prod-only deps stage so the runner image carries the tiny set of
# packages that tsc-output JavaScript actually requires at runtime (notably
# tslib, which TypeScript emits a `require("tslib")` for whenever
# importHelpers=true). Keeping this distinct from the dev-deps `deps` stage
# means the final image stays small and free of build-time toolchains.
FROM node:22-alpine AS prod-deps
WORKDIR /app
COPY package*.json ./
COPY packages/land-grab-core/package.json ./packages/land-grab-core/
COPY packages/land-grab-protocol/package.json ./packages/land-grab-protocol/
RUN npm ci --omit=dev --ignore-scripts

FROM node:22-alpine AS runner
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder   /app/dist/server  ./
COPY --from=builder   /app/dist/client   ./client-react
COPY --from=builder   /app/apps/land-grab-web/dist ./land-grab-web
COPY --from=builder   /app/package.json ./package.json
# node_modules/@emoji-app/* are links into packages/, which the server loads LandGrab from.
COPY --from=builder   /app/packages     ./packages
EXPOSE 3000
CMD ["node", "main.js"]
