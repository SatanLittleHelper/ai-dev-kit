# Class Structure

- Separate guard clauses, data preparation, calls, and result handling inside methods with blank lines.
- A function, method, or constructor with 4+ parameters takes one named object parameter, destructured; define its type inline or in a nearby `*.types.ts` file. Exceptions:
  - a constructor of a decorated class that a DI container instantiates;
  - a function, method, or constructor with a decorated parameter (NestJS controller handlers and the like);
  - a signature dictated by a framework or library: it calls the function, passes the arguments positionally, and you cannot change that call (Express error middleware). If its API offers a form with up to three parameters or an object that is enough for the task, use that form. Otherwise add `// eslint-disable-next-line kit/max-params -- <which API dictates the signature>`; this suppression needs no question to the user.
