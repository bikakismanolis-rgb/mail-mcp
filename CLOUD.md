# Mail MCP • Πιλοτική σύνδεση Yahoo

Η νέα διαδρομή /api/cloud είναι απενεργοποιημένη από προεπιλογή.
Επιτρέπει μόνο list_accounts και list_folders για ένα προκαθορισμένο Yahoo.
Το /mcp και το /setup διατηρούν την προηγούμενη συμπεριφορά τους και παραμένουν
ξεχωριστές διαδρομές με ευρύτερα δικαιώματα. Μην τις εκθέσεις σε κοινόχρηστη υπηρεσία.

## Δοκιμή σε απομονωμένο περιβάλλον

1. Εκτέλεσε npm ci, npm run typecheck και npm test με Node 22 ή 24.
2. Χρησιμοποίησε ξεχωριστό deployment με δοκιμαστικό Yahoo, χωρίς δεδομένα παραγωγής.
   Η υπάρχουσα loadConfig απαιτεί MCP_AUTH_TOKEN και MAIL_ACCOUNTS ή MAIL_ACCOUNT_*.
3. Χρειάζεται εξωτερικός OAuth server με discovery, authorization code με PKCE,
   εγγραφή του client του ChatGPT, υποστήριξη resource και RFC 7662 με client_secret_basic.
   Το introspection πρέπει να δέχεται μόνο access tokens για αυτόν τον πόρο και
   να επιστρέφει active, iss, sub, aud, exp και scope. Έλεγξε το συμβόλαιο πριν
   επιλέξεις πάροχο. Δεν έχει επιβεβαιωθεί συμβατότητα με Supabase.
4. Ρύθμισε στο περιβάλλον του server τις ακόλουθες τιμές. Μη βάζεις κλειδιά σε URL ή στο Git.

| Μεταβλητή | Τιμή |
| --- | --- |
| CLOUD_ORIGIN | Δημόσιο HTTPS origin του δοκιμαστικού deployment |
| CLOUD_ISSUER | Ακριβής τιμή του iss του παρόχου |
| CLOUD_INTROSPECTION | HTTPS endpoint στο ίδιο origin με τον issuer |
| CLOUD_CLIENT_ID και CLOUD_CLIENT_SECRET | Διαπιστευτήρια του server για introspection |
| CLOUD_SUBJECT | Σταθερό sub του μοναδικού εγκεκριμένου χρήστη |
| CLOUD_YAHOO_ID | Ακριβές id του δοκιμαστικού Yahoo |
| CLOUD_ENABLED | true μόνο αφού ελεγχθούν οι προηγούμενες τιμές |

5. Το audience πρέπει να περιλαμβάνει το CLOUD_ORIGIN με κατάληξη /api/cloud.
   Το απαιτούμενο scope είναι mail:folders. Έλεγξε ότι το GET στη διαδρομή
   /.well-known/oauth-protected-resource/api/cloud επιστρέφει τα δημόσια metadata
   και ότι POST χωρίς token επιστρέφει 401 με WWW-Authenticate.
6. Σύνδεσε το /api/cloud από συμβατό client. Έλεγξε το πλήθος φακέλων και
   την ύπαρξη INBOX σε υπολογιστή και κινητό με τον ίδιο λογαριασμό ChatGPT.
   Κατέγραψε αν χρειάστηκε δεύτερη εξουσιοδότηση. Ανάκλησε το token και έλεγξε
   ότι η επόμενη κλήση απορρίπτεται. Για απενεργοποίηση αφαίρεσε το CLOUD_ENABLED
   και κάνε νέο deployment.

Δεν υλοποιούνται εδώ η οθόνη σύνδεσης, η αποθήκευση διαπιστευτηρίων ανά χρήστη
ή ο συγχρονισμός μεταξύ συσκευών. Η τοπική δοκιμή χρησιμοποιεί εικονικό issuer
και δεν επικοινωνεί με Yahoo.

[OpenAI authentication](https://developers.openai.com/plugins/build/auth)
