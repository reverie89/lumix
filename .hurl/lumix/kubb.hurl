GET {{HOST}}/{{KUBBCONFIG}}/manifest.json
HTTP 200

GET {{HOST}}/{{KUBBCONFIG}}/catalog/series/kubb.series.TVSeries.json
HTTP 200

GET {{HOST}}/{{KUBBCONFIG}}/catalog/movie/kubb.movie.Korean.json
HTTP 200

GET {{HOST}}/{{KUBBCONFIG}}/catalog/series/kubb.series.Popular.json
HTTP 200

# Meta and stream route on the kubb: prefixed ids the catalog rows carry
GET {{HOST}}/{{KUBBCONFIG}}/meta/series/kubb:thAxXxmZ8A7.json
HTTP 200

GET {{HOST}}/{{KUBBCONFIG}}/stream/series/kubb:thAxXxmZ8A7:1:1.json
HTTP 200

GET {{HOST}}/{{KUBBCONFIG}}/subtitles/series/kubb:thAxXxmZ8A7:1:1.json
HTTP 200
