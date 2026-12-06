# Security

Please report a vulnerability privately through GitHub: the repository's **Security** tab → **Report a
vulnerability**. Do not open a public issue for it. You will get an answer within two weeks.

In scope: the site (the app at pearsonkyle.github.io/Exoplanet-Science-Lab and its pages), the MCP server in `mcp/`,
the Python package in `python/`, and the workflows in `.github/workflows/`. The site runs in the browser with no
server of its own; an API key typed into the assistant stays in that browser (for the tab only, unless the user ticks
"remember") and is sent only to the endpoint the user entered. No key ships with the repository.
