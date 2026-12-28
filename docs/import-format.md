# Import format — bottles as JSON

*Import Bottles* in a cellar's menu takes a JSON file as well as the files of other apps. This page is for somebody who writes such a file, for example from a spreadsheet or another program. To move whole cellars with their racks between two Cellarion servers, use the [export format](./export-format.md) instead.

The file is a list of items (or an object with that list as `bottles`). One item is one wine in one vintage, with a `quantity`:

```json
{
  "wineName": "Albe",
  "producer": "G.D. Vajra",
  "vintage": "2019",
  "country": "Italy",
  "region": "Piedmont",
  "appellation": "Barolo",
  "type": "red",
  "price": 299,
  "currency": "SEK",
  "bottleSize": "750ml",
  "quantity": 2,
  "purchaseDate": "2024-03-15",
  "purchaseLocation": "Systembolaget",
  "notes": "Beautiful nebbiolo",
  "rating": 4.2,
  "ratingScale": "5",
  "rackName": "Rack A",
  "rackPosition": 5,
  "addToHistory": false
}
```

For bottles that are already drunk, add these, and they go to the history:

```json
{
  "addToHistory": true,
  "consumedReason": "drank",
  "consumedAt": "2025-12-24",
  "consumedNote": "Opened for Christmas",
  "consumedRating": 4.5,
  "consumedRatingScale": "5",
  "dateAdded": "2024-06-01"
}
```
