# Same MySQL version as the database, for a matching mysqldump.
FROM mysql:8.4
COPY backup.sh /usr/local/bin/backup.sh
RUN chmod +x /usr/local/bin/backup.sh
ENTRYPOINT ["/usr/local/bin/backup.sh"]
