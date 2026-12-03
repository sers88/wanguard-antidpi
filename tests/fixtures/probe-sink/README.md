# probe-sink test certificate

Self-signed certificate + key for `sink.test` (CN and SAN), used by
`tests/test-probe.sh` as the TLS sink's identity and as the trust anchor
(`CURL_CA_BUNDLE`) for the probe legs.

- `sink.crt` / `sink.key` - RSA 2048, valid 10 years (until 2036-12).
- Generated once with OpenSSL in a throwaway container; regenerated only
  if it expires:

  ```sh
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
    -keyout sink.key -out sink.crt \
    -subj /CN=sink.test -addext subjectAltName=DNS:sink.test
  ```

There is nothing secret here: the domain is a reserved test TLD, the key
guards nothing. Do not reuse it anywhere real.
