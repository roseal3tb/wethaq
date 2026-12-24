# Images of the recovered environment that the repository does not already have (compose.yml). The build context is the
# approved revision of the repository; no secret is copied into an image.
ARG NODE_IMAGE=node:22-bookworm-slim
ARG PYTHON_IMAGE=python:3.13-slim-bookworm
ARG CADDY_IMAGE=caddy:2-alpine

FROM ${NODE_IMAGE} AS dashboard
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.ts tsconfig.json ./
COPY public public
COPY src src
RUN VITE_WETHAQ_LIVE=true npx vite build --outDir dist-live

FROM ${CADDY_IMAGE} AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=dashboard /app/dist-live /srv

FROM ${NODE_IMAGE} AS api-deps
WORKDIR /work
COPY wethaq-api/package.json wethaq-api/package-lock.json ./
RUN npm ci --no-audit --no-fund

# Node.js, the API's packages and Python with the forecast service's driver: the forecast worker, the operator commands
# and the evaluation scripts. The code itself is mounted read-only at /work/app (and the original release at /work/old).
FROM ${PYTHON_IMAGE} AS tools
WORKDIR /work
COPY --from=api-deps /usr/local/bin/node /usr/local/bin/node
COPY --from=api-deps /work/node_modules /work/node_modules
COPY forecast-service/requirements.txt /work/requirements.txt
RUN pip install --no-cache-dir -r /work/requirements.txt
ENV PATH="/work/node_modules/.bin:${PATH}" PYTHONDONTWRITEBYTECODE=1
