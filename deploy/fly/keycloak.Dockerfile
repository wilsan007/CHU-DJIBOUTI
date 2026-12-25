# Keycloak 26 avec le domaine « chu » importé au démarrage (secrets fournis par les secrets Fly, jamais dans l'image).
FROM quay.io/keycloak/keycloak:26.0 AS build
ENV KC_DB=postgres KC_HEALTH_ENABLED=true KC_HTTP_RELATIVE_PATH=/auth
RUN /opt/keycloak/bin/kc.sh build
# Le domaine n'est importé qu'au premier démarrage sur une base vide (ensuite Keycloak l'ignore) : l'adresse publique de
# retour du client chu-web est donc inscrite dans l'image pour une base neuve ; sur une base existante, la modifier
# par l'API d'administration.
USER root
COPY infra/keycloak/realm-chu.json /tmp/realm-chu.json
# Le client de test « chu-dev-cli » (mot de passe direct, hors page de connexion) est inactif dans l'image publique : la
# construction échoue s'il reste actif. Pour les scripts de test, l'activer le temps du test (voir README).
RUN sed -i '/"clientId": "chu-dev-cli"/,/"enabled"/ s|"enabled": true|"enabled": false|' /tmp/realm-chu.json \
 && grep -A3 '"clientId": "chu-dev-cli"' /tmp/realm-chu.json | grep -q '"enabled": false'
RUN sed -i \
      -e 's|"redirectUris": \["http://localhost:8080/\*"\]|"redirectUris": ["https://chu-djibouti-edge.fly.dev/*"]|' \
      -e 's|"webOrigins": \["http://localhost:8080"\]|"webOrigins": ["https://chu-djibouti-edge.fly.dev"]|' /tmp/realm-chu.json \
 && grep -q 'chu-djibouti-edge.fly.dev/\*' /tmp/realm-chu.json && grep -q '"webOrigins": \["https://chu-djibouti-edge.fly.dev"\]' /tmp/realm-chu.json
FROM quay.io/keycloak/keycloak:26.0
COPY --from=build /opt/keycloak/ /opt/keycloak/
COPY --from=build /tmp/realm-chu.json /opt/keycloak/data/import/realm-chu.json
ENV KC_DB=postgres KC_HTTP_ENABLED=true KC_PROXY_HEADERS=xforwarded KC_HTTP_RELATIVE_PATH=/auth
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized", "--import-realm"]
