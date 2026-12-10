# Security

Please report a vulnerability privately, through
[Report a vulnerability](https://github.com/krzysztofkaim/code.red/security/advisories/new), not in a public issue.

Only the latest version is supported. The compiler trusts the project it builds: pages, translations and shaders
are source code. A way for that source to read or write files outside its project is a vulnerability; so is
generated output in which a value of the state becomes markup instead of text.

`dev` and `preview` are local servers for one developer and are not meant to face a network.
