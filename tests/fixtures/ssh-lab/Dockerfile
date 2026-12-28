FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates \
      openssh-server \
      build-essential \
      file \
      gdb \
      python3 \
      python3-ipykernel \
      python3-numpy \
      nodejs \
      npm \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /run/sshd \
 && ssh-keygen -A \
 && useradd -m -s /bin/bash lab \
 && echo 'lab:lab-local-only-2026' | chpasswd

EXPOSE 22

CMD ["/usr/sbin/sshd", "-D", "-e", "-o", "PasswordAuthentication=yes", "-o", "UsePAM=no", "-o", "PermitRootLogin=no"]
