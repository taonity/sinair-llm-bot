FROM postgres:16

RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-psycopg2 python3-yaml && rm -rf /var/lib/apt/lists/*

COPY templates/docker/backup /opt/backup
COPY backend/src/main/resources/application.yaml /opt/backup/application.yaml

ENTRYPOINT ["sh", "/opt/backup/run-scheduled.sh"]
