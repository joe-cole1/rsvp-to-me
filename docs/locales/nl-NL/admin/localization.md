---
title: Talen en vertalingen bijdragen
description: Persoonlijke taalkeuze, talen van meldingen en vertalingen bijdragen.
category: Configuratie
audience: admin
order: 45
---

# Talen en vertalingen bijdragen {#languages-and-translation-contributions}

## Je taal kiezen {#choosing-your-language}

Gebruik op elke pagina de taalknop (een 文A-pictogram met de code van de huidige taal, zoals NL) rechtsboven, direct naast je profiel. De knop staat ook op de inlogpagina en op toegangsschermen voor evenementen. Je keuze behoudt de huidige URL en ingevulde formuliervelden.

Als je bent ingelogd, wordt de keuze in je account en deze browser opgeslagen. Als je bent uitgelogd, wordt de keuze alleen in de cookie van deze browser bewaard. De browservoorkeur blijft een jaar geldig. Een opgeslagen accountvoorkeur heeft voorrang op de browservoorkeur. Zonder beide gebruiken de pagina's van een evenement de [taal van het evenement](#event-language) en andere pagina's de [standaardtaal van de site](#site-default-language). Na een geslaagde aanmelding neemt een account zonder opgeslagen voorkeur de uitdrukkelijke browserkeuze over. Een inloglink aanvragen of een aanmelding als gast versturen verandert nooit de taal van een ander account.

Engels is de ingebouwde standaard. Niet-ondersteunde of verwijderde talen vallen terug op de standaardtaal van de site en daarna op Engels. De taalheaders van de browser bepalen de keuze niet automatisch. Titels, beschrijvingen, vragen, namen van gasten, notities en andere zelfgeschreven inhoud blijven ongewijzigd. Datums gebruiken de taal van de bezoeker en de tijdzone van het evenement.

## Standaardtaal van de site {#site-default-language}

Beheerders kiezen de taal voor mensen die zelf geen taal hebben gekozen via **Beheerpaneel → Standaardinstellingen → Standaardtaal**. De lijst bevat dezelfde talen als het menu in de kopbalk en wordt opgeslagen zodra je een taal kiest. De eerste beheerder kan de taal ook als **Taal van de site** kiezen op de pagina `/setup`; die keuze wordt pas opgeslagen nadat de installatie-e-mail is geverifieerd en het account de eerste beheerder is geworden.

De taal van een pagina wordt in deze volgorde gekozen:

1. De opgeslagen taal van het ingelogde account.
2. De in de browser gekozen taal.
3. Op de pagina's van een evenement de [taal van het evenement](#event-language), als het er een heeft.
4. De standaardtaal van de site.
5. Engels.

De standaardtaal geldt ook voor e-mails en sms-berichten aan ontvangers zonder opgeslagen taal, behalve voor berichten over een evenement met een eigen taal. Een wijziging verandert nooit de opgeslagen of in de browser gekozen taal van iemand, en accounts zonder opgeslagen taal volgen latere wijzigingen. Ontbreekt de opgeslagen waarde of wordt die niet meer ondersteund, dan wordt Engels gebruikt. De instelling wordt opgeslagen als de rij `default_locale` in `SystemConfig` en zit daardoor in databaseback-ups; er is geen omgevingsvariabele voor.

## Taal van het evenement {#event-language}

Hosts en cohosts kiezen de taal van een evenement via **Evenementinstellingen → Taal**. De eerste optie, **Standaard van de site**, noemt de huidige standaardtaal van de site en volgt die ook als een beheerder hem wijzigt. Een nieuw evenement begint in de opgeslagen accounttaal van de host die het maakt, of op Standaard van de site als die host geen taal heeft. Evenementen die al bestonden voordat deze instelling er was, gebruiken Standaard van de site.

Voor bezoekers die geen taal hebben gekozen, wordt de taal van het evenement gebruikt op de pagina's ervan: de evenementpagina, de pagina's voor aanmelden en de gastenlijst, de pagina met meldingsinstellingen voor gasten, de evenementinstellingen en de voorbeeldafbeeldingen voor sociale media. Ook alle e-mails en sms-berichten over het evenement aan ontvangers zonder opgeslagen taal gebruiken die taal: uitnodigingen, bevestigingen en goedkeuringen van aanmeldingen, herinneringen, updates, meldingen aan hosts, uitnodigingen voor cohosts, verificatie van contactgegevens voor gasten van het evenement en sms-antwoorden over dat ene evenement. De bevestiging van een gastaanmelding gebruikt nog steeds de taal van de browser waarmee de gast heeft gereageerd, als de gast daar een taal heeft gekozen.

De kopbalk en menu's blijven op evenementpagina's in de standaardtaal van de site (of de taal die de bezoeker heeft gekozen), zodat je de taal van een evenement nooit meeneemt als je het verlaat. Een wijziging van de taal geldt voor berichten die daarna worden verstuurd. Het adres van een geannuleerd of niet-bestaand evenement toont altijd de standaardtaal van de site, zodat de instelling nooit wordt prijsgegeven. De instelling wordt opgeslagen in de kolom `uiLocale` van het evenement (leeg betekent Standaard van de site) en zit in de gegevensexport van het account.

## Talen van e-mail en sms {#email-and-sms-languages}

Standaard systeeme-mails en sms-berichten gebruiken de opgeslagen accounttaal van de ontvanger. Ontvangers zonder opgeslagen taal krijgen bij berichten over een evenement met een eigen taal de [taal van het evenement](#event-language) en anders de [standaardtaal van de site](#site-default-language), Engels tenzij een beheerder een andere taal heeft gekozen. Een inlogbericht kan de gekozen taal van de aanvragende browser gebruiken als de ontvanger nog geen taal heeft opgeslagen. Die keuze wordt pas na een geverifieerde aanmelding opgeslagen. De bevestiging van een gastaanmelding kan ook de taal gebruiken van de browser waarmee de gast heeft gereageerd, zonder die op te slaan. Antwoorden per sms hebben geen browser en gebruiken dus de opgeslagen taal, dan de taal van het evenement als het antwoord over één evenement gaat, en dan de standaardtaal van de site. Berichten voor het verifiëren van profielcontactgegevens gebruiken de huidige taal van de ingelogde gebruiker: opgeslagen, dan browser, dan de standaardtaal van de site. Verificatiecodes voor meldingscontacten, in de meldingsinstellingen van een gebruiker of van een gast voor één aanmelding, volgen de persoon die de code aanvraagt: diens opgeslagen taal, dan de gekozen taal van de browser, dan voor een gast de taal van het evenement, dan de standaardtaal van de site. Voorbeelden en testberichten gebruiken de gekozen taal van de beheerder.

Zelfgeschreven berichten van organisatoren en aangepaste e-mailsjablonen van beheerders blijven in elke taal letterlijk behouden. Bestaande vervanging van tijdelijke aanduidingen blijft op aangepaste sjablonen van toepassing. Inkomende sms-opdrachten blijven in elke taal `YES`, `NO` en `MAYBE`.

Herinneringen behouden de bestaande voltooiingsmarkeringen per evenement en type en het bestaande resultaatgedrag van de verzender. Als één taalbatch mislukt nadat een andere is geaccepteerd, kan een nieuwe poging een al geaccepteerde batch herhalen. Lokalisatie garandeert niet dat een bericht precies één keer wordt bezorgd.

## Een taal toevoegen {#adding-a-language}

Vertalingen worden via gewone pull requests beoordeeld. Er is geen uploadfunctie voor vertalingen in de draaiende app en geen externe vertaaldienst.

1. Kies een BCP 47-taalcode, bijvoorbeeld `fr-FR`.
2. Voeg `messages/<locale>.json` toe. Volg de geneste sleutels van `messages/en-US.json`. Een geregistreerde taal moet elke sleutel vertalen: de catalogustests mislukken bij een ontbrekende of onbekende sleutel. Een sleutel die toch ontbreekt, valt tijdens gebruik terug op Engels.
3. Registreer de code in `messages/locales.json` met `nativeName`, `dir` (`ltr` of `rtl`) en een `flag`-pad. Voeg de SVG-vlag toe onder `public/` en gebruik de lokaal gehoste URL. Het register bepaalt de keuzelijst en validatie van ondersteunde talen. Voor een nieuwe taal zijn geen component- of databaseschemawijzigingen nodig. De volgorde van de items in het bestand maakt niet uit: het menu toont altijd eerst Engels en daarna de overige talen alfabetisch op `nativeName`.
4. Gebruik ICU-berichten. Behoud namen van parameters en rich-text-tags exact. Behoud de betekenis, schrijf volledige zinnen, gebruik ICU-meervoudsvormen en neem de verplichte `other`-tak op. Vertaal geen vaste enumwaarden, routepaden, omgevingsvariabelen of opdrachten. Schrijf vóór ICU-syntaxis twee apostroffen als je één letterlijke apostrof wilt tonen.
5. Voeg eventueel volledige hulpartikelen toe zoals hieronder beschreven.
6. Voer `npm test -- tests/lib/i18n* tests/lib/docs.test.ts tests/lib/docs-localization.test.tsx` uit, gevolgd door `npm run test:components -- tests/components/DocsPanel.test.tsx`. Voor de geïntegreerde wijziging blijft de volledige preflight van de repository verplicht.

De namespaces voor e-mail, sms en herinneringen worden alleen op de server gebruikt. Alleen de gekozen UI-catalogus wordt naar de browser gestuurd. Elke taal in `messages/locales.json` wordt met een volledige catalogus geleverd. Een wijziging die Engelse tekst toevoegt, moet dezelfde sleutels daarom aan elke geregistreerde taal toevoegen.

## Hulpartikelen vertalen {#translating-help-articles}

Engelse artikelen in `docs/admin/` en `docs/host/` bepalen de vaste bestandsnamen, volgorde en doelgroep. Voeg een vertaling toe onder `docs/locales/<locale>/<audience>/<same-slug>.md`. Vertaal de titel, beschrijving, categorie en volledige inhoud. Laat een onvoltooid artikel weg, zodat het volledige Engelse artikel verschijnt. Terugvalinhoud behoudt de eigen taal en leesrichting.

Elke vertaalde kop moet eindigen op het bestaande anker van de bijbehorende Engelse kop, bijvoorbeeld `## Inloggen {#signing-in}`. De weergave verbergt die markering en behoudt de vaste ID. Schakel geen ruwe HTML in. Behoud Markdown-linkdoelen en afbeeldingspaden. Vertaalde links moeten ook werken als hun doel terugvalt op Engels. Behoud codeblokken, namen van omgevingsvariabelen, opdrachten, URL’s en zelfgeschreven voorbeelden. Voer de documentatietests uit om vaste koppen, onderlinge links, meegeleverde afbeeldingen en artikelterugval te controleren.

De productie-Dockerfile kopieert de volledige map `docs/`, inclusief taalvarianten. Voor nieuwe talen hoeft de Dockerfile niet te veranderen.
