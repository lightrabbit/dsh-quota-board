{
  "name": {{PACKAGE_JSON}},
  "version": "0.1.0",
  "private": true,
  "description": {{DESCRIPTION_JSON}},
  "type": "module",
  "main": "./src/index.js",
  "exports": {
    ".": "./src/index.js",
    "./package.json": "./package.json"
  },
  "files": [
    "src/",
    "cordis.patch.yml",
    "README.md"
  ],
  "scripts": {
    "test": "node --test test/fixture.test.mjs"
  },
  "engines": {
    "dsh": {{DSH_ENGINE_RANGE_JSON}}
  },
  "dsh": {
    "manifestVersion": 1,
    "bundle": {
      "patch": "./cordis.patch.yml"
    }
  },
  "peerDependencies": {
    {{CORDIS_PACKAGE_JSON}}: {{CORDIS_RANGE_JSON}},
    {{HOST_PACKAGE_NAME_JSON}}: {{HOST_PACKAGE_RANGE_JSON}}
  }
}
