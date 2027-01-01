# Token authorization provenance

`AuthorizationSignatures.sol` is a compact adaptation of the EIP-712 hashing and
ECDSA recovery logic in OpenZeppelin Contracts v5.2.0 at commit
`acd4ff74de833399287ed6b31b4debf6b2b35527`, released under the MIT license:

- upstream repository: `https://github.com/OpenZeppelin/openzeppelin-contracts`
- release: `v5.2.0`
- source modules: `utils/cryptography/EIP712.sol`, `ECDSA.sol`, and
  `MessageHashUtils.sol`

Local modifications keep only the domain separator, typed-data hash, and strict
EOA recovery operations needed here; recompute the domain separator for the
current chain and token on every call; pin Solidity to `0.8.39`; use repository
formatting; and replace custom errors with descriptive revert strings.
