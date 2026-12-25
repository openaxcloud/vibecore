# Use a reviewed digest-pinned Node runtime. Build context is this directory.
ARG WIRE_NODE_IMAGE
FROM ${WIRE_NODE_IMAGE}
WORKDIR /wire
COPY --chown=65532:65532 start.mjs wire.mjs /wire/
USER 65532:65532
ENTRYPOINT ["node", "/wire/start.mjs"]
