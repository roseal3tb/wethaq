FROM p00a/node22-ca:local
WORKDIR /app
COPY package.json index.js ./
RUN npm install --omit=dev --no-audit --no-fund
ENV CHAINCODE_SERVER_ADDRESS=0.0.0.0:9999
EXPOSE 9999
CMD ["sh","-c","npm start"]
