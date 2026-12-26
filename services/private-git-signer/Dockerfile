# Supply a reviewed digest-pinned Node runtime without git, shell or package manager.
# Build context contains only the locally bundled start.mjs.
ARG SIGNER_NODE_IMAGE
FROM ${SIGNER_NODE_IMAGE}
WORKDIR /signer
COPY --chown=65532:65532 start.mjs /signer/start.mjs
USER 65532:65532
ENTRYPOINT ["node", "/signer/start.mjs"]
