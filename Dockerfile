FROM node:20-bookworm

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8

# Starter tools (add more any time with: pkg install <name>)
RUN apt-get update && apt-get install -y --no-install-recommends \
      bash bash-completion nano vim htop curl wget git tmux procps less \
      ca-certificates python3 python3-pip unzip zip jq openssh-client \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY . .
RUN install -m 755 bin/pkg /usr/local/bin/pkg \
 && install -d /opt/kawaii \
 && install -m 644 etc/bashrc /opt/kawaii/bashrc \
 && chmod +x start.sh

ENV NODE_ENV=production PORT=3000
EXPOSE 3000
CMD ["./start.sh"]
