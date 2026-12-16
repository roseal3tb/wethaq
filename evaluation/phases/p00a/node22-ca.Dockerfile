FROM node:22-bookworm-slim
COPY ca-bundle.crt /etc/ssl/certs/sandbox-ca-bundle.crt
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/sandbox-ca-bundle.crt
