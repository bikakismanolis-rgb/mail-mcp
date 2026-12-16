# Mail MCP · Ανεξάρτητο OAuth σε κοινόχρηστο έργο

Στο Mine χρησιμοποιείται μόνο το CLOUD_PROVIDER=isolated και το [isolated.sql](isolated.sql).
Μην εκτελέσεις το mail-cloud.sql στο Mine. Μην αλλάξεις το Supabase Auth ή τις υφιστάμενες πολιτικές.
Το isolated.sql εφαρμόζεται μία φορά και δημιουργεί το schema mail_mcp και τον ρόλο
mail_mcp_runtime χωρίς δυνατότητα εισόδου. Ακολουθεί ξεχωριστή ασφαλής ρύθμιση
κωδικού και ενεργοποίηση LOGIN. Ο ρόλος καλεί μόνο τη mail_mcp.run στο συγκεκριμένο
schema. Οι υπάρχουσες παραχωρήσεις προς PUBLIC εξακολουθούν να ισχύουν.

## Ρυθμίσεις δοκιμής

- CLOUD_PROVIDER=isolated, CLOUD_ENABLED=true και CLOUD_ORIGIN ίσο με το HTTPS origin του server.
- MAIL_POOL_HOST από το Transaction Pooler του έργου, θύρα 6543,
  MAIL_POOL_USER με μορφή mail_mcp_runtime.PROJECTREF και MAIL_POOL_PASSWORD ως μυστικό.
- MAILCLOUD_KEY ως ξεχωριστό μυστικό 32 τυχαίων bytes σε Base64.
  Αλλαγή του κλειδιού ή του origin απαιτεί εκ νέου σύνδεση του Yahoo.
- Χρησιμοποίησε μόνο ελεγμένο branch. Η διαδρομή /api/ready ελέγχει τη βάση σε Preview.
  Η πρόσβαση στο /api/cloud από το ChatGPT χρειάζεται δημόσιο HTTPS origin.
  Διατήρησε την προστασία των υπόλοιπων previews.

## Λειτουργία

Το ChatGPT συνδέεται με CIMD, σταθερό callback, PKCE S256 και scope mail:folders.
Η σελίδα /api/authorize ελέγχει τον κωδικό εφαρμογής Yahoo μέσω λίστας φακέλων.
Το Mail MCP δίνει μόνο list_accounts και list_folders. Μία άδεια ανά γραμματοκιβώτιο,
έως 30 ημέρες. Τα access tokens ισχύουν 10 λεπτά και η ανανέωση αντικαθιστά το προηγούμενο ζεύγος.
Η νέα έγκριση αντικαθιστά την προηγούμενη ακόμη και αν η ανταλλαγή κωδικού δεν ολοκληρωθεί.
Αποσύνδεση μέσω /api/authorize?manage=1 ή /api/revoke. Αν χαθεί ο κωδικός,
ανάκληση και στο Yahoo. Οι ληγμένες εγγραφές καθαρίζονται στην επόμενη προσπάθεια σύνδεσης.
Το κλειδί Yahoo μπορεί να επιτρέπει ευρύτερες ενέργειες από τα δύο εργαλεία.

Πριν από δημόσια χρήση έλεγξε τη συμπεριφορά του πραγματικού client, την αποσύνδεση,
τη χρήση από δεύτερη συσκευή, την προστασία από κατάχρηση και την πολιτική διατήρησης.
Το πιλοτικό σύστημα δεν έχει ελεγχθεί για εμπορική διάθεση.

---

## Παλαιότερες εναλλακτικές για διαφορετικές εγκαταστάσεις

# Mail MCP · Πιλοτική σύνδεση Yahoo με Supabase

Το /api/cloud δίνει μόνο list_accounts και list_folders. Ένας προσκεκλημένος χρήστης
συνδέει ένα Yahoo με την ίδια διεύθυνση που επαληθεύει στο Supabase Auth.
Το OAuth συνδέει τον MCP client με το Mail MCP. Η πρόσβαση IMAP στο Yahoo
χρησιμοποιεί κωδικό εφαρμογής που μπορεί να έχει ευρύτερες δυνατότητες από τα δύο εργαλεία.

## Εγκατάσταση σε απομονωμένο περιβάλλον

1. Σε ξεχωριστό έργο Supabase χωρίς άλλα δεδομένα, ενεργοποίησε ασύμμετρη υπογραφή ES256
   ή RS256, email OTP με {{ .Token }} στο πρότυπο Magic Link και SMTP για τον παραλήπτη.
   Πρόσθεσε τον χρήστη δοκιμής. Η φόρμα δεν δημιουργεί νέους χρήστες.
2. Χρησιμοποίησε ξεχωριστό Vercel project με σταθερό HTTPS origin, χωρίς κοινές
   μεταβλητές παραγωγής. Όρισε στο Supabase Site URL το origin και στο OAuth Server
   το authorization path /api/link. Κράτησε το dynamic registration κλειστό.
3. Δημιούργησε προκαθορισμένο OAuth client για authorization code με PKCE S256.
   Αντίγραψε ακριβώς το callback από την οθόνη του συγκεκριμένου MCP client.
   Χρησιμοποίησε το ίδιο client ID στο Supabase, στην εφαρμογή και στο ChatGPT.
   Αν η επιφάνεια σύνδεσης δεν επιτρέπει προκαθορισμένο client, σταμάτησε τη δοκιμή εκεί.
4. Εκτέλεσε μία φορά το [mail-cloud.sql](mail-cloud.sql). Πρόσθεσε τη ρύθμιση
   αντικαθιστώντας τις δύο ενδεικτικές τιμές και ενεργοποίησε το public.mail_claims
   ως Custom Access Token Hook στο Auth.

```sql
insert into mail_private.config(client_id,resource)
values ('<oauth-client-uuid>', 'https://<test-domain>/api/cloud');
```

| Μεταβλητή στο Vercel | Τιμή |
|---|---|
| CLOUD_PROVIDER | supabase |
| CLOUD_ORIGIN | HTTPS origin χωρίς τελική κάθετο |
| MAILCLOUD_PROJECT | https://PROJECTREF.supabase.co |
| MAILCLOUD_PUBLIC | sb_publishable_… |
| MAILCLOUD_SECRET | sb_secret_… μόνο στον server |
| MAILCLOUD_CLIENT | UUID του OAuth client |
| MAILCLOUD_CALLBACK | Ακριβές HTTPS callback χωρίς query |
| MAILCLOUD_KEY | 32 τυχαία bytes ως Base64, διατήρησε ασφαλές αντίγραφο εκτός βάσης |
| CLOUD_ENABLED | true μετά την ολοκλήρωση της ρύθμισης |

Μη χρησιμοποιήσεις τοπικά κλειδιά από άλλο project. Απόφυγε καταγραφή request bodies,
authorization headers ή κωδικών. Χωρίς το MAILCLOUD_KEY οι συνδέσεις χρειάζονται εκ νέου καταχώριση.
Το CLOUD_PROVIDER=supabase απενεργοποιεί το παλιό /api/mcp μαζί με τα rewrites του.
Μη χρησιμοποιήσεις το src/local.ts για αυτήν την εγκατάσταση.

## Έλεγχος πριν από χρήση

- Τρέξε npm ci, npm run typecheck και npm test με Node 22 ή 24.
- Επιβεβαίωσε 404 στο /mcp, 401 στο POST /api/cloud χωρίς token και δημόσια metadata
  στο /.well-known/oauth-protected-resource/api/cloud. Έλεγξε συμβατότητα με το discovery του issuer.
- Από το ChatGPT ξεκίνησε OAuth στο /api/cloud, επαλήθευσε τη διεύθυνση,
  πρόσθεσε τον κωδικό εφαρμογής Yahoo και έγκρινε τον client. Έλεγξε τις αξιώσεις
  aud, client_id και mail_grant χωρίς καταγραφή token. Δοκίμασε και ανανέωση token.
- Περιορίσου στο πλήθος φακέλων και στην ύπαρξη INBOX. Δοκίμασε τον ίδιο λογαριασμό από
  δεύτερη συσκευή. Ο συγχρονισμός ανάμεσα σε συσκευές εξαρτάται από τον client.
- Στο /api/link επίλεξε αποσύνδεση. Έλεγξε απόρριψη του παλιού access token και
  επιβεβαίωσε χωριστά ανάκληση του refresh token. Η διαγραφή της σύνδεσης δεν
  ακυρώνει τον κωδικό εφαρμογής στον πάροχο Yahoo. Αν η ανάκληση OAuth αποτύχει,
  μην επανασυνδεθείς πριν την ολοκληρώσεις στο Supabase.
- Για προσωρινή διακοπή όρισε CLOUD_ENABLED=false και κάνε redeploy.

Οι τοπικές δοκιμές χρησιμοποιούν εικονικό issuer, κλειδιά δοκιμών και PGlite.
Δεν πιστοποιούν διαθεσιμότητα του OAuth σε συγκεκριμένο λογαριασμό ή συσκευή.
Πριν από δημόσια χρήση χρειάζονται όρια αιτημάτων, έλεγχος ασφαλείας,
διαχείριση αλλαγής κλειδιών και διαδικασία διαγραφής αντιγράφων ασφαλείας.

[Supabase MCP](https://supabase.com/docs/guides/auth/oauth-server/mcp-authentication) ·
[OAuth claims](https://supabase.com/docs/guides/auth/oauth-server/token-security) ·
[OpenAI OAuth](https://developers.openai.com/plugins/build/auth)

---

## Εναλλακτική λειτουργία ενός χρήστη με CLOUD_PROVIDER=introspection

Η νέα διαδρομή /api/cloud είναι απενεργοποιημένη από προεπιλογή.
Επιτρέπει μόνο list_accounts και list_folders για ένα προκαθορισμένο Yahoo.
Το /mcp και το /setup διατηρούν την προηγούμενη συμπεριφορά τους και παραμένουν
ξεχωριστές διαδρομές με ευρύτερα δικαιώματα. Μην τις εκθέσεις σε κοινόχρηστη υπηρεσία.

### Δοκιμή σε απομονωμένο περιβάλλον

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
