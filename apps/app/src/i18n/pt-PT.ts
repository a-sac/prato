export const ptPT = {
  app: {
    name: 'Prato',
    shortName: 'Prato',
    tagline: 'As refeições da semana, sem complicações.',
    description:
      'Planeia as refeições da semana, junta as compras numa só lista e aprende com o que comeste.',
  },
  pwa: {
    updateAvailable: 'Há uma nova versão do Prato.',
    update: 'Atualizar',
    later: 'Agora não',
  },
  nav: {
    label: 'Navegação principal',
    today: 'Hoje',
    week: 'Semana',
    shopping: 'Compras',
    me: 'Eu',
  },
  shell: { skipToContent: 'Saltar para o conteúdo', pageTitle: '{page} · Prato' },
  states: {
    loading: 'A carregar…',
    offline: 'Sem ligação à internet. Algumas informações podem não estar atualizadas.',
    error: {
      title: 'Algo correu mal',
      body: 'Não foi possível mostrar este ecrã. Tenta outra vez.',
      retry: 'Tentar outra vez',
    },
  },
  auth: {
    signIn: {
      title: 'Entrar',
      submit: 'Entrar',
      pending: 'A entrar…',
      forgot: 'Esqueceste-te da palavra-passe? Fala com quem gere o Prato.',
      noAccount: 'Ainda não tens conta?',
    },
    signUp: {
      title: 'Criar conta',
      submit: 'Criar conta',
      pending: 'A criar conta…',
      haveAccount: 'Já tens conta?',
    },
    fields: {
      name: 'Nome',
      email: 'Email',
      password: 'Palavra-passe',
      passwordHint: 'Pelo menos {min} caracteres.',
      errors: {
        nameRequired: 'Escreve o teu nome.',
        nameTooLong: 'O nome pode ter até {max} caracteres.',
        nameInvalid: 'O nome tem caracteres que não são permitidos.',
        passwordTooShort: 'A palavra-passe precisa de pelo menos {min} caracteres.',
        passwordTooLong: 'A palavra-passe pode ter até {max} caracteres.',
        emailRequired: 'Escreve o teu email.',
        emailInvalid: 'Escreve um email válido.',
        passwordRequired: 'Escreve a tua palavra-passe.',
      },
    },
    password: { show: 'Mostrar palavra-passe' },
    errors: {
      invalidCredentials: 'Email ou palavra-passe incorretos.',
      rateLimited: 'Demasiadas tentativas. Espera um minuto e tenta outra vez.',
      forbidden: 'Não foi possível confirmar o pedido. Recarrega a página e tenta outra vez.',
      unavailable: 'Não é possível entrar neste momento. Tenta mais tarde.',
      offline: 'Sem ligação à internet. Liga-te e tenta outra vez.',
      generic: 'Algo correu mal. Tenta outra vez.',
      signUpUnavailable: 'Não foi possível criar conta com estes dados. Se já tens conta, entra.',
      signUpRateLimited: 'Demasiadas tentativas. Espera um pouco e tenta outra vez.',
      oauthRequestInvalid:
        'Este pedido de ligação expirou ou não é válido. Volta ao Claude e tenta ligar de novo.',
    },
  },
  oauth: {
    title: 'Dar acesso ao Prato?',
    requestFrom: 'Pedido de {host}',
    client: {
      claude: 'Claude (claude.ai)',
      claudeLocal: 'Claude Code (no teu computador)',
      unverified: 'uma aplicação não verificada',
    },
    signedInAs: 'Ligado como {name}',
    notYou: 'Não és tu?',
    accountChanged: 'A sessão mudou para outra conta. Confirma o nome acima antes de continuar.',
    redirectTo: 'A resposta vai para {host}.',
    access:
      'Vai poder ver e alterar, em teu nome, o que vês na app: planos, refeições, registos e lista de compras.',
    privacy: 'Os dados de saúde da outra pessoa da casa nunca são partilhados.',
    onlyYou: 'Só aceites se foste tu que acabaste de pedir esta ligação.',
    loopback:
      'Esta ligação entrega o acesso a um programa neste dispositivo. Só aceites se o abriste tu.',
    allow: 'Permitir',
    deny: 'Recusar',
    pending: 'A enviar…',
    footnote: 'Podes desligar quando quiseres em Eu → Ligar ao Claude.',
    invalid: {
      title: 'Pedido não válido',
      body: 'Este pedido expirou ou não é válido. Volta ao Claude e tenta ligar de novo.',
    },
    unavailable: {
      title: 'Não foi possível ligar agora',
      body: 'Espera um minuto e tenta ligar de novo a partir do Claude.',
    },
    goToApp: 'Ir para o Prato',
    errors: {
      offline: 'Sem ligação à internet. Liga-te e tenta outra vez.',
      rateLimited: 'Demasiadas tentativas. Espera um minuto e tenta outra vez.',
      generic: 'Não foi possível enviar a resposta. Tenta outra vez.',
    },
  },
  notFound: {
    title: 'Página não encontrada',
    body: 'Este endereço não existe ou já não está disponível.',
    back: 'Voltar a Hoje',
  },
  screens: {
    today: {
      emptyTitle: 'Ainda não há nada para hoje',
      emptyBody: 'Esta secção ainda não tem conteúdo.',
    },
    week: {
      emptyTitle: 'Ainda não há semana planeada',
      emptyBody: 'Esta secção ainda não tem conteúdo.',
    },
    shopping: {
      emptyTitle: 'A lista de compras está vazia',
      emptyBody: 'Esta secção ainda não tem conteúdo.',
    },
    household: {
      refreshFailed: 'Não foi possível atualizar a tua casa. Tenta outra vez.',
      create: {
        title: 'Criar casa',
        name: 'Nome da casa',
        nameHint: 'Opcional.',
        submit: 'Criar casa',
        pending: 'A criar casa…',
        inviteHint: 'Recebeste um convite? Abre a ligação que te enviaram.',
        errors: {
          invitePending:
            'Tens um convite à espera. Abre a ligação que recebeste para te juntares a essa casa.',
          nameTooLong: 'O nome pode ter até 80 caracteres.',
          failed: 'Não foi possível criar a casa. Tenta outra vez.',
        },
      },
      accept: {
        title: 'Aceitar convite',
        intro: 'Recebeste um convite para te juntares a uma casa no Prato.',
        privacy:
          'Os teus dados de dieta e saúde continuam privados. Podes escolher o que partilhas em Eu → Casa.',
        submit: 'Juntar-me à casa',
        pending: 'A juntar-te à casa…',
        invalid: 'Esta ligação já não é válida. Pede uma ligação nova a quem te convidou.',
        createHousehold: 'Criar casa',
        already: 'Já fazes parte de uma casa.',
        goToday: 'Ir para Hoje',
        failed: 'Não foi possível aceitar o convite. Tenta outra vez.',
      },
      home: {
        title: 'Casa',
        back: 'Eu',
        unnamed: 'A tua casa',
        members: 'Pessoas da casa',
        self: '(tu)',
        owner: 'Gere a casa',
      },
      invite: {
        title: 'Convidar alguém',
        email: 'Email da pessoa',
        create: 'Criar ligação',
        creating: 'A criar ligação…',
        link: 'Ligação do convite',
        copy: 'Copiar ligação',
        share: 'Partilhar',
        validUntil: 'Válida até {date}',
        onceHint: 'Por segurança, só mostramos esta ligação agora. Partilha-a só com essa pessoa.',
        open: 'Convite para {email} · válido até {date}',
        expired: 'O convite para {email} expirou.',
        newLink: 'Criar nova ligação',
        cancel: 'Cancelar convite',
        cancelling: 'A cancelar…',
        copied: 'Ligação copiada.',
        copyFailed: 'Não foi possível copiar. Seleciona a ligação e copia-a.',
        shareTitle: 'Convite para o Prato',
        shareText: 'Junta-te à minha casa no Prato.',
        cancelled: 'Convite cancelado.',
        cancelFailed: 'Não foi possível cancelar o convite. Tenta outra vez.',
        dialog: {
          title: 'Cancelar o convite?',
          body: 'A ligação deixa de funcionar. Podes criar uma nova quando quiseres.',
          keep: 'Manter convite',
          confirm: 'Cancelar convite',
        },
        errors: {
          emailInvalid: 'Escreve um email válido.',
          emailSelf: 'Esse é o teu email. Escreve o da pessoa que queres convidar.',
          emailNotAllowed: 'Este email não tem acesso ao Prato. Fala com quem gere o Prato.',
          full: 'A casa já tem duas pessoas.',
          forbidden: 'Só quem gere a casa pode convidar.',
          failed: 'Não foi possível criar a ligação. Tenta outra vez.',
        },
      },
      rename: {
        label: 'Nome da casa',
        hint: 'Opcional.',
        save: 'Guardar nome',
        saving: 'A guardar…',
        saved: 'Nome guardado.',
        errors: {
          nameTooLong: 'O nome pode ter até 80 caracteres.',
          failed: 'Não foi possível guardar o nome. Tenta outra vez.',
        },
      },
      sharing: {
        title: 'O que partilho',
        intro: 'Só é partilhado o que ativares aqui. Podes desligar quando quiseres.',
        privateByDefault: 'Os teus dados de dieta e saúde são privados até os ativares.',
        groups: {
          meals: 'Refeições',
          diet: 'Dieta e saúde',
        },
        personalMeals: {
          label: 'Nomes das refeições pessoais',
          description: 'O nome, a receita e a porção do que só tu comes.',
        },
        portions: {
          label: 'Porções nas refeições da casa',
          description: 'A tua porção nas refeições que comem juntos.',
        },
        plan: {
          label: 'Plano alimentar',
          description: 'A estrutura do teu plano: refeições, porções e equivalentes.',
        },
        goals: {
          label: 'Objetivos',
          description: 'Os teus objetivos diários e intervalos estimados.',
        },
        logs: {
          label: 'Registos e cumprimento',
          description: 'O que registaste e como correu face ao plano.',
        },
        supplements: {
          label: 'Suplementos',
          description: 'A lista, a dose e quando os tomas.',
        },
        training: {
          label: 'Treino',
          description: 'Os teus dias, horários e tipo de treino.',
        },
        measurements: {
          legend: 'Medidas',
          off: 'Não partilhar',
          trend: 'Só a tendência',
          trendDescription:
            'Se subiu, desceu ou ficou igual, só por semanas completas. Sem valores nem dias.',
          full: 'Valores',
          fullDescription:
            'As medidas com datas, e a altura, o sexo e o ano de nascimento usados nas estimativas.',
        },
        notes: {
          readOnly: 'A outra pessoa vê quais destas opções tens ativas, e só pode ler.',
          noUnsee: 'Desligar impede que veja daqui para a frente, mas não apaga o que já viu.',
          shopping:
            'Os ingredientes das tuas refeições pessoais entram sempre na lista de compras da casa.',
          claude:
            'O Claude da outra pessoa segue estas mesmas opções. Só as podes mudar aqui, na app.',
        },
        saved: 'Guardado.',
        failed: 'Não foi possível guardar. Tenta outra vez.',
        unconfirmed:
          'Não foi possível confirmar o que ficou guardado. Voltamos a verificar quando houver ligação.',
        offline: 'Sem ligação. Liga-te à internet para alterar.',
        sharesWithYou: 'Partilha contigo: {list}',
        sharesNothing: 'Não partilha dados de dieta contigo.',
        sharedMeasurementsTrend: 'Medidas (só a tendência)',
        sharedMeasurements: 'Medidas',
      },
    },
    me: {
      account: {
        title: 'Conta',
        signedInAs: 'Sessão iniciada como {name}',
        signOut: 'Terminar sessão',
        signingOut: 'A terminar sessão…',
        signOutFailed: 'Não foi possível terminar a sessão. Tenta outra vez.',
      },
    },
  },
} as const;
